import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import type { EntityManager } from 'typeorm';
import type {
  CampaignDeliveryFaceRow,
  CampaignDeliveryReport,
  CurrencyRevenueRollup,
  MarketplaceAnalyticsReport,
  PartnerMarketUtilization,
  PartnerSiteUtilizationRow,
  PartnerUtilizationReport,
  ReportFormat,
  ReportKind,
  ReportRunSummary,
  ReportScheduleCadence,
  ReportScheduleSummary,
  ReportingCampaignOption,
} from '@abonten/contracts/reporting';
import { MembershipEntity } from '../auth/entities/membership.entity';
import { UserCapabilityOverrideEntity } from '../auth/entities/user-capability-override.entity';
import { UserEntity } from '../auth/entities/user.entity';
import { CapabilityResolverService } from '../capabilities/capability-resolver.service';
import { Capability } from '../capabilities/capability.enum';
import type { OrganizationRole } from '../capabilities/organization-roles';
import { DatabaseService } from '../common/database.service';
import { AuditLogEntity } from '../common/entities/audit-log.entity';
import { OrganizationEntity } from '../common/entities/organization.entity';
import { ReportDefinitionEntity } from '../common/entities/report-definition.entity';
import { ReportRunEntity } from '../common/entities/report-run.entity';
import { StorageService } from '../common/storage.service';
import type { CreateReportExportDto, CreateReportScheduleDto } from './dto/reporting.dto';
import { buildCsvBuffer, buildExecutivePdf } from './pdf-report.builder';

export interface ReportingActor {
  userId: string;
  organizationId: string;
  ip?: string;
}

interface AuthorizedReportingActor {
  userId: string;
  userName: string;
  organizationId: string;
  orgType: 'brand' | 'agency' | 'media_partner' | 'platform';
  orgName: string;
  caps: Set<Capability>;
}

const ACTIVE_BOOKING_STATUSES = ['requested', 'held', 'confirmed'] as const;

const CADENCE_CRON: Record<ReportScheduleCadence, string> = {
  daily: '0 8 * * *',
  weekly: '0 8 * * 1',
  monthly: '0 8 1 * *',
};

function cronToCadence(schedule: string | undefined | null): ReportScheduleCadence {
  if (!schedule) return 'weekly';
  if (schedule === '0 8 * * *' || schedule.includes('daily')) return 'daily';
  if (schedule === '0 8 1 * *' || schedule.includes('monthly')) return 'monthly';
  return 'weekly';
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function slugifyFilePart(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'report'
  );
}

function formatMoney(amount: number, currency: string): string {
  return `${currency} ${Math.round(amount).toLocaleString('en-US')}`;
}

function isoDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

@Injectable()
export class ReportingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly capabilities: CapabilityResolverService,
    private readonly storage: StorageService,
  ) {}

  private async authorize(
    manager: EntityManager,
    actor: ReportingActor,
  ): Promise<AuthorizedReportingActor> {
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
    const overrides = await manager.getRepository(UserCapabilityOverrideEntity).find({
      where: { userId: actor.userId, organizationId: actor.organizationId },
    });
    const caps = this.capabilities.resolveScoped(
      membership.role as OrganizationRole,
      overrides,
      org.type,
    );
    return {
      userId: user.id,
      userName: user.name,
      organizationId: org.id,
      orgType: org.type as AuthorizedReportingActor['orgType'],
      orgName: org.name,
      caps,
    };
  }

  private assertCanViewKind(auth: AuthorizedReportingActor, kind: ReportKind): void {
    if (kind === 'marketplace_analytics') {
      if (
        auth.orgType !== 'platform' ||
        (!auth.caps.has(Capability.PLATFORM_ADMIN) && !auth.caps.has(Capability.REPORT_MANAGE))
      ) {
        throw new ForbiddenException('Platform admin privileges required for marketplace analytics.');
      }
      return;
    }

    if (kind === 'partner_utilization') {
      if (auth.orgType === 'media_partner') {
        if (
          !auth.caps.has(Capability.REPORT_VIEW) &&
          !auth.caps.has(Capability.INVENTORY_VIEW) &&
          !auth.caps.has(Capability.BOOKING_VIEW)
        ) {
          throw new ForbiddenException('Report or inventory viewing permission required.');
        }
        return;
      }
      if (
        auth.orgType === 'platform' &&
        (auth.caps.has(Capability.PLATFORM_ADMIN) || auth.caps.has(Capability.REPORT_MANAGE))
      ) {
        return;
      }
      throw new ForbiddenException('Partner utilization reports are available to media partners and platform admins.');
    }

    // campaign_delivery
    if (auth.orgType === 'agency' || auth.orgType === 'brand') {
      if (!auth.caps.has(Capability.REPORT_VIEW) && !auth.caps.has(Capability.CAMPAIGN_VIEW)) {
        throw new ForbiddenException('Campaign or report viewing permission required.');
      }
      return;
    }
    if (
      auth.orgType === 'platform' &&
      (auth.caps.has(Capability.PLATFORM_ADMIN) || auth.caps.has(Capability.REPORT_MANAGE))
    ) {
      return;
    }
    throw new ForbiddenException('Campaign delivery reports are available to agencies, brand clients, and platform admins.');
  }

  private assertCanExportKind(auth: AuthorizedReportingActor, kind: ReportKind): void {
    this.assertCanViewKind(auth, kind);
    if (auth.orgType === 'platform') {
      if (!auth.caps.has(Capability.PLATFORM_ADMIN) && !auth.caps.has(Capability.REPORT_MANAGE)) {
        throw new ForbiddenException('Report management permission required.');
      }
      return;
    }
    // Brand client viewers/admins hold REPORT_VIEW (not REPORT_EXPORT) by role design,
    // while agencies & partners hold REPORT_EXPORT or REPORT_VIEW.
    if (auth.orgType === 'brand') {
      if (!auth.caps.has(Capability.REPORT_VIEW) && !auth.caps.has(Capability.REPORT_EXPORT)) {
        throw new ForbiddenException('Report permission required to export campaign reports.');
      }
      return;
    }
    if (!auth.caps.has(Capability.REPORT_EXPORT) && !auth.caps.has(Capability.REPORT_VIEW)) {
      throw new ForbiddenException('Report export permission required.');
    }
  }

  private async writeAudit(
    manager: EntityManager,
    actor: ReportingActor,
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

  // ---------------------------------------------------------------------------
  // 1. Campaign Delivery & Cost Reconciliation Report (Agency, Brand, Platform)
  // ---------------------------------------------------------------------------

  async getCampaignDeliveryReport(
    actor: ReportingActor,
    campaignId?: string,
  ): Promise<CampaignDeliveryReport> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor);
      this.assertCanViewKind(auth, 'campaign_delivery');
      return this.buildCampaignDeliveryReport(manager, auth, campaignId);
    });
  }

  private async buildCampaignDeliveryReport(
    manager: EntityManager,
    auth: AuthorizedReportingActor,
    requestedCampaignId?: string,
  ): Promise<CampaignDeliveryReport> {
    const generatedAt = new Date().toISOString();

    let scopeWhere = '1=1';
    const scopeParams: unknown[] = [];
    if (auth.orgType === 'brand') {
      scopeWhere = 'c.client_org_id = $1';
      scopeParams.push(auth.organizationId);
    } else if (auth.orgType === 'agency') {
      scopeWhere = 'c.organization_id = $1';
      scopeParams.push(auth.organizationId);
    }

    const campaigns = await manager.query<
      Array<{
        id: string;
        name: string;
        status: string;
        currency: string | null;
        total_budget: number | null;
        flight_start: Date | string | null;
        flight_end: Date | string | null;
        agency_org_name: string | null;
        client_org_name: string | null;
      }>
    >(
      `
      SELECT
        c.id,
        c.name,
        c.status,
        c.currency,
        c.total_budget,
        c.flight_start,
        c.flight_end,
        agency.name AS agency_org_name,
        client.name AS client_org_name
      FROM campaigns c
      LEFT JOIN organizations agency ON agency.id::text = c.organization_id::text
      LEFT JOIN organizations client ON client.id::text = c.client_org_id::text
      WHERE ${scopeWhere}
      ORDER BY c.created_at DESC
      `,
      scopeParams,
    );

    const availableCampaigns: ReportingCampaignOption[] = campaigns.map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      currency: c.currency ?? 'NGN',
      clientOrgName: c.client_org_name,
      agencyOrgName: c.agency_org_name,
      flightStart: isoDate(c.flight_start),
      flightEnd: isoDate(c.flight_end),
    }));

    if (campaigns.length === 0) {
      return {
        generatedAt,
        viewerOrgId: auth.organizationId,
        viewerOrgName: auth.orgName,
        viewerOrgType: auth.orgType,
        availableCampaigns: [],
        campaign: null,
        summary: {
          totalFaces: 0,
          confirmedFaces: 0,
          heldFaces: 0,
          requestedFaces: 0,
          checkedFaces: 0,
          intactFaces: 0,
          exceptionFaces: 0,
          pendingCheckFaces: 0,
          popCompliancePct: 0,
          totalPopChecks: 0,
          openIssues: 0,
          resolvedIssues: 0,
          breachedSlaIssues: 0,
          planningBudgetCap: null,
          issuedSubtotal: 0,
          issuedTaxes: 0,
          issuedTotal: 0,
          pipelineSubtotal: 0,
        },
        rows: [],
      };
    }

    const selected = requestedCampaignId
      ? campaigns.find((c) => c.id === requestedCampaignId)
      : campaigns[0];

    if (requestedCampaignId && !selected) {
      throw new NotFoundException('Campaign not found in your organization scope.');
    }

    const target = selected ?? campaigns[0];

    const bookingRows = await manager.query<
      Array<{
        booking_id: string;
        campaign_item_id: string | null;
        site_id: string;
        site_code: string;
        site_name: string;
        city: string | null;
        country: string;
        format: string;
        face_id: string;
        face_label: string;
        width: number;
        height: number;
        units: string;
        partner_org_name: string;
        booking_status: string;
        start_date: string | Date;
        end_date: string | Date;
        rate: number | null;
        currency: string | null;
        fx_rate_ref: number | null;
        quote_status: string | null;
        quote_subtotal: number | null;
        quote_taxes: number | null;
        quote_total: number | null;
        quote_fx: number | null;
      }>
    >(
      `
      SELECT
        b.id AS booking_id,
        b.campaign_item_id,
        s.id AS site_id,
        s.code AS site_code,
        s.name AS site_name,
        s.city,
        s.country,
        s.format,
        f.id AS face_id,
        f.face_label,
        f.width,
        f.height,
        f.units,
        partner.name AS partner_org_name,
        b.status AS booking_status,
        b.start_date,
        b.end_date,
        b.rate,
        b.currency,
        b.fx_rate_ref,
        q.status AS quote_status,
        q.subtotal AS quote_subtotal,
        q.taxes AS quote_taxes,
        q.total AS quote_total,
        q.fx_rate_ref AS quote_fx
      FROM campaign_items ci
      INNER JOIN bookings b ON b.campaign_item_id::text = ci.id::text
      INNER JOIN site_faces f ON f.id::text = b.face_id::text
      INNER JOIN billboard_sites s ON s.id::text = f.site_id::text
      INNER JOIN organizations partner ON partner.id::text = s.organization_id::text
      LEFT JOIN LATERAL (
        SELECT status, subtotal, taxes, total, fx_rate_ref
        FROM quotes
        WHERE booking_id::text = b.id::text
        ORDER BY created_at DESC
        LIMIT 1
      ) q ON TRUE
      WHERE ci.campaign_id::text = $1::text
        AND b.status <> 'cancelled'
      ORDER BY s.code ASC, f.face_label ASC
      `,
      [target.id],
    );

    const bookingIds = bookingRows.map((r) => r.booking_id);

    const popRows =
      bookingIds.length > 0
        ? await manager.query<
            Array<{
              booking_id: string;
              status: string;
              captured_at: Date | string | null;
              created_at: Date | string;
              integrity_flags: Record<string, unknown> | null;
            }>
          >(
            `
            SELECT booking_id, status, captured_at, created_at, integrity_flags
            FROM proofs_of_performance
            WHERE booking_id::text = ANY($1::text[])
            ORDER BY COALESCE(captured_at, created_at) DESC
            `,
            [bookingIds],
          )
        : [];

    const issueRows = await manager.query<
      Array<{
        booking_id: string | null;
        status: string;
        severity: string | null;
        due_at: Date | string | null;
      }>
    >(
      `
      SELECT booking_id, status, severity, due_at
      FROM issues
      WHERE campaign_id::text = $1::text
      `,
      [target.id],
    );

    // Index POP checks per booking
    const popCountByBooking = new Map<string, number>();
    const latestPopByBooking = new Map<
      string,
      {
        status: string;
        capturedAt: string | null;
        distanceMetres: number | null;
        geofenceStatus: string | null;
      }
    >();

    for (const p of popRows) {
      popCountByBooking.set(p.booking_id, (popCountByBooking.get(p.booking_id) ?? 0) + 1);
      if (!latestPopByBooking.has(p.booking_id)) {
        const flags = p.integrity_flags ?? {};
        const dist = typeof flags.distanceMetres === 'number' ? flags.distanceMetres : null;
        const geo = typeof flags.geofenceStatus === 'string' ? flags.geofenceStatus : null;
        latestPopByBooking.set(p.booking_id, {
          status: p.status,
          capturedAt: isoDate(p.captured_at ?? p.created_at),
          distanceMetres: dist,
          geofenceStatus: geo,
        });
      }
    }

    // Index Issues per booking & overall
    const openIssueCountByBooking = new Map<string, number>();
    const severityByBooking = new Map<string, string>();
    const severityRank: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };
    const nowMs = Date.now();
    let openIssues = 0;
    let resolvedIssues = 0;
    let breachedSlaIssues = 0;

    for (const iss of issueRows) {
      const isClosed = iss.status === 'resolved' || iss.status === 'closed';
      if (isClosed) {
        resolvedIssues += 1;
      } else {
        openIssues += 1;
        if (iss.due_at && new Date(iss.due_at).getTime() < nowMs) {
          breachedSlaIssues += 1;
        }
        if (iss.booking_id) {
          openIssueCountByBooking.set(
            iss.booking_id,
            (openIssueCountByBooking.get(iss.booking_id) ?? 0) + 1,
          );
          const sev = iss.severity ?? 'medium';
          const prev = severityByBooking.get(iss.booking_id);
          if (!prev || (severityRank[sev] ?? 0) > (severityRank[prev] ?? 0)) {
            severityByBooking.set(iss.booking_id, sev);
          }
        }
      }
    }

    let confirmedFaces = 0;
    let heldFaces = 0;
    let requestedFaces = 0;
    let checkedFaces = 0;
    let intactFaces = 0;
    let exceptionFaces = 0;
    let issuedSubtotal = 0;
    let issuedTaxes = 0;
    let issuedTotal = 0;
    let pipelineSubtotal = 0;
    let campaignFxRef: number | null = null;

    const rows: CampaignDeliveryFaceRow[] = bookingRows.map((b) => {
      const latestPop = latestPopByBooking.get(b.booking_id);
      const popCount = popCountByBooking.get(b.booking_id) ?? 0;

      if (b.booking_status === 'confirmed') confirmedFaces += 1;
      else if (b.booking_status === 'held') heldFaces += 1;
      else if (b.booking_status === 'requested') requestedFaces += 1;

      if (latestPop) {
        checkedFaces += 1;
        if (latestPop.status === 'intact') intactFaces += 1;
        else exceptionFaces += 1;
      }

      const rateNum = Number(b.rate ?? 0);
      const qSub = Number(b.quote_subtotal ?? 0);
      const qTax = Number(b.quote_taxes ?? 0);
      const qTot = Number(b.quote_total ?? 0);

      if (b.quote_fx && campaignFxRef === null) campaignFxRef = Number(b.quote_fx);
      else if (b.fx_rate_ref && campaignFxRef === null) campaignFxRef = Number(b.fx_rate_ref);

      if (b.booking_status === 'confirmed') {
        issuedSubtotal += qSub > 0 ? qSub : rateNum;
        issuedTaxes += qTax;
        issuedTotal += qTot > 0 ? qTot : rateNum + qTax;
      } else if (b.booking_status === 'held' || b.booking_status === 'requested') {
        pipelineSubtotal += qSub > 0 ? qSub : rateNum;
      }

      return {
        bookingId: b.booking_id,
        campaignItemId: b.campaign_item_id,
        siteId: b.site_id,
        siteCode: b.site_code,
        siteName: b.site_name,
        city: b.city ?? 'Unknown',
        country: b.country,
        format: b.format,
        faceId: b.face_id,
        faceLabel: b.face_label,
        width: Number(b.width),
        height: Number(b.height),
        units: b.units,
        partnerOrgName: b.partner_org_name,
        bookingStatus: b.booking_status,
        startDate: String(b.start_date).slice(0, 10),
        endDate: String(b.end_date).slice(0, 10),
        rate: rateNum,
        currency: b.currency ?? target.currency ?? 'NGN',
        quoteStatus: b.quote_status,
        quoteSubtotal: qSub,
        quoteTaxes: qTax,
        quoteTotal: qTot,
        fxRateRef: b.quote_fx ?? b.fx_rate_ref ?? null,
        popCount,
        latestPopStatus: latestPop?.status ?? null,
        latestPopCapturedAt: latestPop?.capturedAt ?? null,
        latestPopDistanceMetres: latestPop?.distanceMetres ?? null,
        latestPopGeofenceStatus: latestPop?.geofenceStatus ?? null,
        openIssueCount: openIssueCountByBooking.get(b.booking_id) ?? 0,
        highestIssueSeverity: severityByBooking.get(b.booking_id) ?? null,
      };
    });

    const totalFaces = rows.length;
    const pendingCheckFaces = Math.max(0, totalFaces - checkedFaces);

    return {
      generatedAt,
      viewerOrgId: auth.organizationId,
      viewerOrgName: auth.orgName,
      viewerOrgType: auth.orgType,
      availableCampaigns,
      campaign: {
        id: target.id,
        name: target.name,
        status: target.status,
        currency: target.currency ?? 'NGN',
        totalBudget: target.total_budget !== null ? Number(target.total_budget) : null,
        flightStart: isoDate(target.flight_start),
        flightEnd: isoDate(target.flight_end),
        agencyOrgName: target.agency_org_name,
        clientOrgName: target.client_org_name,
        fxRateRef: campaignFxRef,
      },
      summary: {
        totalFaces,
        confirmedFaces,
        heldFaces,
        requestedFaces,
        checkedFaces,
        intactFaces,
        exceptionFaces,
        pendingCheckFaces,
        popCompliancePct: roundPct(checkedFaces, totalFaces),
        totalPopChecks: popRows.length,
        openIssues,
        resolvedIssues,
        breachedSlaIssues,
        planningBudgetCap: target.total_budget !== null ? Number(target.total_budget) : null,
        issuedSubtotal,
        issuedTaxes,
        issuedTotal,
        pipelineSubtotal,
      },
      rows,
    };
  }

  // ---------------------------------------------------------------------------
  // 2. Partner Inventory Utilization & Revenue Analytics (Media Partner)
  // ---------------------------------------------------------------------------

  async getPartnerUtilizationReport(actor: ReportingActor): Promise<PartnerUtilizationReport> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor);
      this.assertCanViewKind(auth, 'partner_utilization');
      return this.buildPartnerUtilizationReport(manager, auth);
    });
  }

  private async buildPartnerUtilizationReport(
    manager: EntityManager,
    auth: AuthorizedReportingActor,
  ): Promise<PartnerUtilizationReport> {
    const generatedAt = new Date().toISOString();
    const isPartner = auth.orgType === 'media_partner';
    const orgFilter = isPartner
      ? 's.organization_id = $1 AND s.demo_agency_id IS NULL AND s.research_agency_id IS NULL'
      : 's.demo_agency_id IS NULL AND s.research_agency_id IS NULL';
    const params = isPartner ? [auth.organizationId] : [];

    const siteRows = await manager.query<
      Array<{
        site_id: string;
        site_code: string;
        site_name: string;
        city: string | null;
        country: string;
        format: string;
        lifecycle_status: string;
        total_faces: string;
        booked_faces: string;
        active_booking_count: string;
        confirmed_booking_count: string;
        held_booking_count: string;
        requested_booking_count: string;
        confirmed_revenue: string;
        confirmed_taxes: string;
        pipeline_revenue: string;
        currency: string | null;
        pop_check_count: string;
        checked_booking_count: string;
        open_issue_count: string;
      }>
    >(
      `
      WITH site_face_counts AS (
        SELECT
          s.id AS site_id,
          COUNT(f.id) FILTER (WHERE f.bookable = TRUE) AS total_faces,
          COUNT(DISTINCT f.id) FILTER (
            WHERE f.bookable = TRUE AND b.id IS NOT NULL
          ) AS booked_faces
        FROM billboard_sites s
        LEFT JOIN site_faces f ON f.site_id::text = s.id::text
        LEFT JOIN bookings b
          ON b.face_id::text = f.id::text
          AND b.status IN ('requested', 'held', 'confirmed')
        WHERE ${orgFilter}
        GROUP BY s.id
      ),
      site_booking_stats AS (
        SELECT
          s.id AS site_id,
          COUNT(DISTINCT b.id) AS active_booking_count,
          COUNT(DISTINCT b.id) FILTER (WHERE b.status = 'confirmed') AS confirmed_booking_count,
          COUNT(DISTINCT b.id) FILTER (WHERE b.status = 'held') AS held_booking_count,
          COUNT(DISTINCT b.id) FILTER (WHERE b.status = 'requested') AS requested_booking_count,
          COALESCE(SUM(CASE WHEN b.status = 'confirmed' THEN COALESCE(q.subtotal, b.rate, 0) ELSE 0 END), 0) AS confirmed_revenue,
          COALESCE(SUM(CASE WHEN b.status = 'confirmed' THEN COALESCE(q.taxes, 0) ELSE 0 END), 0) AS confirmed_taxes,
          COALESCE(SUM(CASE WHEN b.status IN ('held', 'requested') THEN COALESCE(q.subtotal, b.rate, 0) ELSE 0 END), 0) AS pipeline_revenue,
          MAX(b.currency) AS booking_currency,
          COUNT(DISTINCT pop.id) AS pop_check_count,
          COUNT(DISTINCT CASE WHEN pop.id IS NOT NULL THEN b.id END) AS checked_booking_count,
          COUNT(DISTINCT iss.id) FILTER (WHERE iss.status NOT IN ('resolved', 'closed')) AS open_issue_count
        FROM billboard_sites s
        INNER JOIN site_faces f ON f.site_id::text = s.id::text
        INNER JOIN bookings b
          ON b.face_id::text = f.id::text
          AND b.status IN ('requested', 'held', 'confirmed')
        LEFT JOIN LATERAL (
          SELECT subtotal, taxes
          FROM quotes
          WHERE booking_id::text = b.id::text
          ORDER BY created_at DESC
          LIMIT 1
        ) q ON TRUE
        LEFT JOIN proofs_of_performance pop ON pop.booking_id::text = b.id::text
        LEFT JOIN issues iss ON iss.booking_id::text = b.id::text
        WHERE ${orgFilter}
        GROUP BY s.id
      ),
      site_rate_currency AS (
        SELECT DISTINCT ON (site_id) site_id, currency
        FROM rate_cards
        WHERE site_id IS NOT NULL
        ORDER BY site_id, created_at DESC
      )
      SELECT
        s.id AS site_id,
        s.code AS site_code,
        s.name AS site_name,
        s.city,
        s.country,
        s.format,
        s.status AS lifecycle_status,
        COALESCE(fc.total_faces, 0)::text AS total_faces,
        COALESCE(fc.booked_faces, 0)::text AS booked_faces,
        COALESCE(bs.active_booking_count, 0)::text AS active_booking_count,
        COALESCE(bs.confirmed_booking_count, 0)::text AS confirmed_booking_count,
        COALESCE(bs.held_booking_count, 0)::text AS held_booking_count,
        COALESCE(bs.requested_booking_count, 0)::text AS requested_booking_count,
        COALESCE(bs.confirmed_revenue, 0)::text AS confirmed_revenue,
        COALESCE(bs.confirmed_taxes, 0)::text AS confirmed_taxes,
        COALESCE(bs.pipeline_revenue, 0)::text AS pipeline_revenue,
        COALESCE(bs.booking_currency, rc.currency, CASE
          WHEN LOWER(s.country) IN ('ghana', 'gh') THEN 'GHS'
          WHEN LOWER(s.country) IN ('cameroon', 'cm') THEN 'XAF'
          WHEN LOWER(s.country) IN ('benin', 'bj', 'cote d''ivoire', 'ci') THEN 'XOF'
          ELSE 'NGN'
        END) AS currency,
        COALESCE(bs.pop_check_count, 0)::text AS pop_check_count,
        COALESCE(bs.checked_booking_count, 0)::text AS checked_booking_count,
        COALESCE(bs.open_issue_count, 0)::text AS open_issue_count
      FROM billboard_sites s
      LEFT JOIN site_face_counts fc ON fc.site_id::text = s.id::text
      LEFT JOIN site_booking_stats bs ON bs.site_id::text = s.id::text
      LEFT JOIN site_rate_currency rc ON rc.site_id::text = s.id::text
      WHERE ${orgFilter}
      ORDER BY
        COALESCE(bs.confirmed_revenue, 0) + COALESCE(bs.pipeline_revenue, 0) DESC,
        COALESCE(bs.active_booking_count, 0) DESC,
        CASE WHEN s.status = 'listed' THEN 0 ELSE 1 END ASC,
        s.code ASC
      `,
      params,
    );

    let totalSites = 0;
    let listedSites = 0;
    let totalBookableFaces = 0;
    let bookedFaces = 0;
    let activeBookings = 0;
    let confirmedBookings = 0;
    let heldBookings = 0;
    let requestedBookings = 0;
    let popCheckedActiveBookings = 0;
    let openIssues = 0;

    const revenueMap = new Map<string, CurrencyRevenueRollup>();
    const marketMap = new Map<string, PartnerMarketUtilization>();
    const allSites: PartnerSiteUtilizationRow[] = [];

    for (const row of siteRows) {
      const tFaces = Number(row.total_faces);
      const bFaces = Number(row.booked_faces);
      const iFaces = Math.max(0, tFaces - bFaces);
      const activeB = Number(row.active_booking_count);
      const confB = Number(row.confirmed_booking_count);
      const heldB = Number(row.held_booking_count);
      const reqB = Number(row.requested_booking_count);
      const confRev = Number(row.confirmed_revenue);
      const confTax = Number(row.confirmed_taxes);
      const pipeRev = Number(row.pipeline_revenue);
      const popCnt = Number(row.pop_check_count);
      const checkedB = Number(row.checked_booking_count);
      const openIss = Number(row.open_issue_count);
      const currency = row.currency ?? 'NGN';
      const city = row.city ?? 'Unknown';

      totalSites += 1;
      if (row.lifecycle_status === 'listed') listedSites += 1;
      totalBookableFaces += tFaces;
      bookedFaces += bFaces;
      activeBookings += activeB;
      confirmedBookings += confB;
      heldBookings += heldB;
      requestedBookings += reqB;
      popCheckedActiveBookings += checkedB;
      openIssues += openIss;

      if (confRev > 0 || pipeRev > 0) {
        const rev = revenueMap.get(currency) ?? {
          currency,
          confirmedSubtotal: 0,
          confirmedTaxes: 0,
          confirmedTotal: 0,
          pipelineSubtotal: 0,
        };
        rev.confirmedSubtotal += confRev;
        rev.confirmedTaxes += confTax;
        rev.confirmedTotal += confRev + confTax;
        rev.pipelineSubtotal += pipeRev;
        revenueMap.set(currency, rev);
      }

      const marketKey = `${city}|${row.country}`;
      const market = marketMap.get(marketKey) ?? {
        city,
        country: row.country,
        totalFaces: 0,
        bookedFaces: 0,
        idleFaces: 0,
        occupancyPct: 0,
        confirmedRevenue: 0,
        pipelineRevenue: 0,
        currency,
      };
      market.totalFaces += tFaces;
      market.bookedFaces += bFaces;
      market.idleFaces += iFaces;
      market.confirmedRevenue += confRev;
      market.pipelineRevenue += pipeRev;
      marketMap.set(marketKey, market);

      const utilizationStatus: PartnerSiteUtilizationRow['utilizationStatus'] =
        confB > 0 || heldB > 0 ? 'booked' : reqB > 0 ? 'requested' : 'idle';

      allSites.push({
        siteId: row.site_id,
        siteCode: row.site_code,
        siteName: row.site_name,
        city,
        country: row.country,
        format: row.format,
        lifecycleStatus: row.lifecycle_status,
        totalFaces: tFaces,
        bookedFaces: bFaces,
        idleFaces: iFaces,
        occupancyPct: roundPct(bFaces, tFaces),
        activeBookingCount: activeB,
        confirmedBookingCount: confB,
        confirmedRevenue: confRev,
        pipelineRevenue: pipeRev,
        currency,
        popCheckCount: popCnt,
        openIssueCount: openIss,
        utilizationStatus,
      });
    }

    const markets = Array.from(marketMap.values())
      .map((m) => ({
        ...m,
        occupancyPct: roundPct(m.bookedFaces, m.totalFaces),
      }))
      .sort((a, b) => b.bookedFaces - a.bookedFaces || b.totalFaces - a.totalFaces);

    const idleMarketNames = markets
      .filter((m) => m.totalFaces > 0 && m.bookedFaces === 0)
      .map((m) => m.city);

    const idleFaces = Math.max(0, totalBookableFaces - bookedFaces);

    // Return booked/requested sites first plus up to 40 representative idle sites so payloads remain fast & crisp
    const activeSites = allSites.filter((s) => s.utilizationStatus !== 'idle');
    const idleSites = allSites.filter((s) => s.utilizationStatus === 'idle').slice(0, 40);

    return {
      generatedAt,
      organizationId: auth.organizationId,
      organizationName: auth.orgName,
      summary: {
        totalSites,
        listedSites,
        totalBookableFaces,
        bookedFaces,
        idleFaces,
        occupancyPct: roundPct(bookedFaces, totalBookableFaces),
        activeBookings,
        confirmedBookings,
        heldBookings,
        requestedBookings,
        popCheckedActiveBookings,
        popCompliancePct: roundPct(popCheckedActiveBookings, activeBookings),
        openIssues,
        revenueByCurrency: Array.from(revenueMap.values()).sort(
          (a, b) => b.confirmedTotal + b.pipelineSubtotal - (a.confirmedTotal + a.pipelineSubtotal),
        ),
      },
      markets,
      sites: [...activeSites, ...idleSites],
      idleMarketNames,
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Platform-Wide Marketplace Analytics (OMG WeCA Platform Admin Only)
  // ---------------------------------------------------------------------------

  async getMarketplaceAnalyticsReport(actor: ReportingActor): Promise<MarketplaceAnalyticsReport> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor);
      this.assertCanViewKind(auth, 'marketplace_analytics');
      return this.buildMarketplaceAnalyticsReport(manager);
    });
  }

  private async buildMarketplaceAnalyticsReport(
    manager: EntityManager,
  ): Promise<MarketplaceAnalyticsReport> {
    const generatedAt = new Date().toISOString();

    const [orgRow] = await manager.query<
      Array<{
        total: string;
        media_partners: string;
        agencies: string;
        brands: string;
        platform: string;
      }>
    >(`
      SELECT
        COUNT(*)::text AS total,
        COUNT(*) FILTER (WHERE type = 'media_partner')::text AS media_partners,
        COUNT(*) FILTER (WHERE type = 'agency')::text AS agencies,
        COUNT(*) FILTER (WHERE type = 'brand')::text AS brands,
        COUNT(*) FILTER (WHERE type = 'platform')::text AS platform
      FROM organizations
      WHERE status = 'active'
    `);

    const [invRow] = await manager.query<
      Array<{
        total_sites: string;
        listed_sites: string;
        pending_approval_sites: string;
        total_faces: string;
        bookable_faces: string;
        markets_covered: string;
      }>
    >(`
      SELECT
        COUNT(DISTINCT s.id)::text AS total_sites,
        COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'listed')::text AS listed_sites,
        COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'pending_review')::text AS pending_approval_sites,
        COUNT(f.id)::text AS total_faces,
        COUNT(f.id) FILTER (WHERE f.bookable = TRUE)::text AS bookable_faces,
        COUNT(DISTINCT LOWER(COALESCE(s.city, s.country)))::text AS markets_covered
      FROM billboard_sites s
      LEFT JOIN site_faces f ON f.site_id::text = s.id::text
      WHERE s.demo_agency_id IS NULL AND s.research_agency_id IS NULL
    `);

    const [commRow] = await manager.query<
      Array<{
        total_campaigns: string;
        active_campaigns: string;
        total_bookings: string;
        confirmed_bookings: string;
        held_bookings: string;
        requested_bookings: string;
      }>
    >(`
      SELECT
        (SELECT COUNT(*) FROM campaigns)::text AS total_campaigns,
        (SELECT COUNT(*) FROM campaigns WHERE status IN ('active', 'booked', 'live'))::text AS active_campaigns,
        COUNT(b.id) FILTER (WHERE b.status <> 'cancelled')::text AS total_bookings,
        COUNT(b.id) FILTER (WHERE b.status = 'confirmed')::text AS confirmed_bookings,
        COUNT(b.id) FILTER (WHERE b.status = 'held')::text AS held_bookings,
        COUNT(b.id) FILTER (WHERE b.status = 'requested')::text AS requested_bookings
      FROM bookings b
    `);

    const gmvRows = await manager.query<
      Array<{
        currency: string;
        confirmed_subtotal: string;
        confirmed_taxes: string;
        pipeline_subtotal: string;
      }>
    >(`
      SELECT
        COALESCE(b.currency, 'NGN') AS currency,
        COALESCE(SUM(CASE WHEN b.status = 'confirmed' THEN COALESCE(q.subtotal, b.rate, 0) ELSE 0 END), 0)::text AS confirmed_subtotal,
        COALESCE(SUM(CASE WHEN b.status = 'confirmed' THEN COALESCE(q.taxes, 0) ELSE 0 END), 0)::text AS confirmed_taxes,
        COALESCE(SUM(CASE WHEN b.status IN ('held', 'requested') THEN COALESCE(q.subtotal, b.rate, 0) ELSE 0 END), 0)::text AS pipeline_subtotal
      FROM bookings b
      LEFT JOIN LATERAL (
        SELECT subtotal, taxes
        FROM quotes
        WHERE booking_id::text = b.id::text
        ORDER BY created_at DESC
        LIMIT 1
      ) q ON TRUE
      WHERE b.status IN ('requested', 'held', 'confirmed')
      GROUP BY COALESCE(b.currency, 'NGN')
      ORDER BY SUM(COALESCE(q.subtotal, b.rate, 0)) DESC
    `);

    const [compRow] = await manager.query<
      Array<{
        total_pop_checks: string;
        intact_checks: string;
        exception_checks: string;
        total_issues: string;
        open_issues: string;
        resolved_issues: string;
      }>
    >(`
      SELECT
        (SELECT COUNT(*) FROM proofs_of_performance)::text AS total_pop_checks,
        (SELECT COUNT(*) FROM proofs_of_performance WHERE status = 'intact')::text AS intact_checks,
        (SELECT COUNT(*) FROM proofs_of_performance WHERE status <> 'intact')::text AS exception_checks,
        (SELECT COUNT(*) FROM issues)::text AS total_issues,
        (SELECT COUNT(*) FROM issues WHERE status NOT IN ('resolved', 'closed'))::text AS open_issues,
        (SELECT COUNT(*) FROM issues WHERE status IN ('resolved', 'closed'))::text AS resolved_issues
    `);

    const totalPop = Number(compRow?.total_pop_checks ?? 0);
    const intactPop = Number(compRow?.intact_checks ?? 0);

    return {
      generatedAt,
      organizations: {
        total: Number(orgRow?.total ?? 0),
        mediaPartners: Number(orgRow?.media_partners ?? 0),
        agencies: Number(orgRow?.agencies ?? 0),
        brands: Number(orgRow?.brands ?? 0),
        platform: Number(orgRow?.platform ?? 0),
      },
      inventory: {
        totalSites: Number(invRow?.total_sites ?? 0),
        listedSites: Number(invRow?.listed_sites ?? 0),
        pendingApprovalSites: Number(invRow?.pending_approval_sites ?? 0),
        totalFaces: Number(invRow?.total_faces ?? 0),
        bookableFaces: Number(invRow?.bookable_faces ?? 0),
        marketsCovered: Number(invRow?.markets_covered ?? 0),
      },
      commercial: {
        totalCampaigns: Number(commRow?.total_campaigns ?? 0),
        activeCampaigns: Number(commRow?.active_campaigns ?? 0),
        totalBookings: Number(commRow?.total_bookings ?? 0),
        confirmedBookings: Number(commRow?.confirmed_bookings ?? 0),
        heldBookings: Number(commRow?.held_bookings ?? 0),
        requestedBookings: Number(commRow?.requested_bookings ?? 0),
        gmvByCurrency: gmvRows.map((g) => {
          const sub = Number(g.confirmed_subtotal);
          const tax = Number(g.confirmed_taxes);
          return {
            currency: g.currency,
            confirmedSubtotal: sub,
            confirmedTaxes: tax,
            confirmedTotal: sub + tax,
            pipelineSubtotal: Number(g.pipeline_subtotal),
          };
        }),
      },
      compliance: {
        totalPopChecks: totalPop,
        intactChecks: intactPop,
        exceptionChecks: Number(compRow?.exception_checks ?? 0),
        popIntactPct: roundPct(intactPop, totalPop),
        totalIssues: Number(compRow?.total_issues ?? 0),
        openIssues: Number(compRow?.open_issues ?? 0),
        resolvedIssues: Number(compRow?.resolved_issues ?? 0),
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 4. Persisted PDF & CSV Export Generation + Run History + Authenticated Download
  // ---------------------------------------------------------------------------

  async createExport(actor: ReportingActor, dto: CreateReportExportDto): Promise<ReportRunSummary> {
    const runId = randomUUID();
    const startedAt = new Date();

    // Generate payload inside transaction, store file to object storage, then persist run + audit
    const prepared = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor);
      this.assertCanExportKind(auth, dto.kind);

      const artifact = await this.renderReportArtifact(manager, auth, dto.kind, dto.format, dto.campaignId);
      const outputRef = `reports/${runId}.${dto.format}`;
      const contentType = dto.format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8';

      await this.storage.store(outputRef, artifact.buffer, contentType);

      const finishedAt = new Date();
      const runRepo = manager.getRepository(ReportRunEntity);
      const saved = await runRepo.save(
        runRepo.create({
          id: runId,
          ownerOrgId: auth.organizationId,
          outputRef,
          status: 'completed',
          startedAt,
          finishedAt,
          parameters: {
            kind: dto.kind,
            format: dto.format,
            title: artifact.title,
            fileName: artifact.fileName,
            byteSize: artifact.buffer.length,
            campaignId: artifact.campaignId,
          },
        }),
      );

      await this.writeAudit(manager, actor, 'report.exported', 'report_run', saved.id, null, {
        kind: dto.kind,
        format: dto.format,
        fileName: artifact.fileName,
        byteSize: artifact.buffer.length,
        campaignId: artifact.campaignId,
      });

      return this.toRunSummary(saved);
    });

    return prepared;
  }

  async renderReportArtifact(
    manager: EntityManager,
    auth: AuthorizedReportingActor,
    kind: ReportKind,
    format: ReportFormat,
    campaignId?: string,
  ): Promise<{ buffer: Buffer; title: string; fileName: string; campaignId: string | null }> {
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (kind === 'campaign_delivery') {
      const report = await this.buildCampaignDeliveryReport(manager, auth, campaignId);
      if (!report.campaign) {
        throw new BadRequestException('No campaign available in your organization scope to export.');
      }
      const c = report.campaign;
      const title = `Campaign Delivery Report - ${c.name}`;
      const fileName = `${slugifyFilePart(c.name)}_delivery_${dateStamp}.${format}`;

      if (format === 'csv') {
        const buffer = buildCsvBuffer(
          [
            'Campaign',
            'Site Code',
            'Site Name',
            'City',
            'Country',
            'Face',
            'Dimensions',
            'Media Partner',
            'Booking Status',
            'Start Date',
            'End Date',
            'Currency',
            'Rate',
            'Quote Subtotal',
            'Quote Taxes',
            'Quote Total',
            'POP Checks',
            'Latest POP Status',
            'Latest POP Distance (m)',
            'Open Issues',
          ],
          report.rows.map((r) => [
            c.name,
            r.siteCode,
            r.siteName,
            r.city,
            r.country,
            r.faceLabel,
            `${r.width}x${r.height}${r.units}`,
            r.partnerOrgName,
            r.bookingStatus,
            r.startDate,
            r.endDate,
            r.currency,
            r.rate,
            r.quoteSubtotal,
            r.quoteTaxes,
            r.quoteTotal,
            r.popCount,
            r.latestPopStatus ?? 'pending',
            r.latestPopDistanceMetres ?? '',
            r.openIssueCount,
          ]),
        );
        return { buffer, title, fileName, campaignId: c.id };
      }

      const buffer = buildExecutivePdf({
        title: `Campaign Delivery Report: ${c.name}`,
        subtitle: `Agency: ${c.agencyOrgName ?? 'N/A'} | Brand Client: ${c.clientOrgName ?? 'Unassigned'} | Status: ${c.status.toUpperCase()}`,
        organizationName: auth.orgName,
        generatedAtIso: report.generatedAt,
        kpis: [
          {
            label: 'POP Compliance',
            value: `${report.summary.popCompliancePct}% (${report.summary.checkedFaces}/${report.summary.totalFaces})`,
            sublabel: `${report.summary.intactFaces} intact | ${report.summary.exceptionFaces} exception`,
            accent: 'green',
          },
          {
            label: 'Confirmed Delivery',
            value: `${report.summary.confirmedFaces} / ${report.summary.totalFaces} Faces`,
            sublabel: `${report.summary.heldFaces} held | ${report.summary.requestedFaces} requested`,
            accent: 'blue',
          },
          {
            label: 'Issued Spend',
            value: formatMoney(report.summary.issuedSubtotal, c.currency),
            sublabel: `VAT ${formatMoney(report.summary.issuedTaxes, c.currency)}`,
            accent: 'red',
          },
          {
            label: 'Issue SLA Health',
            value: `${report.summary.openIssues} Open | ${report.summary.breachedSlaIssues} Breached`,
            sublabel: `${report.summary.resolvedIssues} resolved`,
            accent: 'amber',
          },
        ],
        sectionTitle: 'Per-Face Delivery & Cost Reconciliation',
        columns: [
          { header: 'Site & Face', width: 150 },
          { header: 'City', width: 65 },
          { header: 'Booking', width: 65 },
          { header: 'Latest POP', width: 85 },
          { header: 'Rate / Issued', width: 95 },
          { header: 'Issues', width: 55 },
        ],
        rows: report.rows.map((r) => [
          `${r.siteCode} - ${r.siteName} (${r.faceLabel})`,
          r.city,
          r.bookingStatus.toUpperCase(),
          r.latestPopStatus
            ? `${r.latestPopStatus}${r.latestPopDistanceMetres !== null ? ` (${r.latestPopDistanceMetres}m)` : ''}`
            : 'Awaiting Check',
          formatMoney(r.quoteSubtotal > 0 ? r.quoteSubtotal : r.rate, r.currency),
          r.openIssueCount > 0 ? `${r.openIssueCount} open` : '0 open',
        ]),
        summaryLines: [
          `Planning Budget Cap: ${c.totalBudget !== null ? formatMoney(c.totalBudget, c.currency) : 'Not set'}`,
          `Confirmed Issued Quotes: ${formatMoney(report.summary.issuedSubtotal, c.currency)} subtotal + ${formatMoney(report.summary.issuedTaxes, c.currency)} VAT = ${formatMoney(report.summary.issuedTotal, c.currency)}`,
          `Pending / Held Pipeline: ${formatMoney(report.summary.pipelineSubtotal, c.currency)} | FX Ref: ${c.fxRateRef ? `${c.fxRateRef} ${c.currency}/USD` : 'Local currency'}`,
          `Total Synced Immutable POP Checks: ${report.summary.totalPopChecks} | No fabricated delivery counts.`,
        ],
      });
      return { buffer, title, fileName, campaignId: c.id };
    }

    if (kind === 'partner_utilization') {
      const report = await this.buildPartnerUtilizationReport(manager, auth);
      const title = `Partner Inventory Utilization - ${report.organizationName}`;
      const fileName = `${slugifyFilePart(report.organizationName)}_utilization_${dateStamp}.${format}`;

      if (format === 'csv') {
        const buffer = buildCsvBuffer(
          [
            'Site Code',
            'Site Name',
            'City',
            'Country',
            'Format',
            'Lifecycle Status',
            'Bookable Faces',
            'Booked Faces',
            'Idle Faces',
            'Occupancy %',
            'Active Bookings',
            'Currency',
            'Confirmed Revenue',
            'Pipeline Revenue',
            'POP Checks',
            'Open Issues',
            'Utilization Status',
          ],
          report.sites.map((s) => [
            s.siteCode,
            s.siteName,
            s.city,
            s.country,
            s.format,
            s.lifecycleStatus,
            s.totalFaces,
            s.bookedFaces,
            s.idleFaces,
            s.occupancyPct,
            s.activeBookingCount,
            s.currency,
            s.confirmedRevenue,
            s.pipelineRevenue,
            s.popCheckCount,
            s.openIssueCount,
            s.utilizationStatus,
          ]),
        );
        return { buffer, title, fileName, campaignId: null };
      }

      const primaryRev = report.summary.revenueByCurrency[0];
      const revHeadline = primaryRev
        ? formatMoney(primaryRev.confirmedSubtotal + primaryRev.pipelineSubtotal, primaryRev.currency)
        : 'NGN 0';
      const revSub = primaryRev
        ? `${formatMoney(primaryRev.confirmedSubtotal, primaryRev.currency)} confirmed`
        : 'No active bookings';

      const buffer = buildExecutivePdf({
        title: `Inventory Utilization & Revenue Statement`,
        subtitle: `Media Partner: ${report.organizationName} | ${report.summary.totalSites} Sites (${report.summary.listedSites} Listed)`,
        organizationName: report.organizationName,
        generatedAtIso: report.generatedAt,
        kpis: [
          {
            label: 'Portfolio Occupancy',
            value: `${report.summary.occupancyPct}% (${report.summary.bookedFaces}/${report.summary.totalBookableFaces})`,
            sublabel: `${report.markets.length} markets covered`,
            accent: 'blue',
          },
          {
            label: 'Idle Bookable Faces',
            value: `${report.summary.idleFaces} Faces`,
            sublabel: 'Available for immediate booking',
            accent: 'amber',
          },
          {
            label: 'Active Revenue Pipeline',
            value: revHeadline,
            sublabel: revSub,
            accent: 'green',
          },
          {
            label: 'Partner POP Compliance',
            value: `${report.summary.popCompliancePct}% Checked`,
            sublabel: `${report.summary.popCheckedActiveBookings}/${report.summary.activeBookings} active bookings`,
            accent: 'red',
          },
        ],
        sectionTitle: 'Site Performance & Idle Inventory Breakdown',
        columns: [
          { header: 'Site & City', width: 175 },
          { header: 'Format', width: 70 },
          { header: 'Status', width: 70 },
          { header: 'Occupancy', width: 75 },
          { header: 'Revenue', width: 125 },
        ],
        rows: report.sites.slice(0, 35).map((s) => [
          `${s.siteCode} - ${s.siteName} (${s.city})`,
          s.format,
          s.utilizationStatus.toUpperCase(),
          `${s.bookedFaces}/${s.totalFaces} (${s.occupancyPct}%)`,
          formatMoney(s.confirmedRevenue + s.pipelineRevenue, s.currency),
        ]),
        summaryLines: [
          ...report.markets.map(
            (m) =>
              `Market ${m.city} (${m.country}): ${m.bookedFaces}/${m.totalFaces} faces booked (${m.occupancyPct}%) | Confirmed ${formatMoney(m.confirmedRevenue, m.currency)} | Pipeline ${formatMoney(m.pipelineRevenue, m.currency)}`,
          ),
          report.idleMarketNames.length > 0
            ? `Optimization Note: Zero active bookings in ${report.idleMarketNames.join(', ')} - review rate cards and viewing profiles.`
            : 'All active markets have booked inventory.',
        ],
      });
      return { buffer, title, fileName, campaignId: null };
    }

    // marketplace_analytics
    const report = await this.buildMarketplaceAnalyticsReport(manager);
    const title = 'OMG WeCA Marketplace Analytics Executive Brief';
    const fileName = `omg_weca_marketplace_analytics_${dateStamp}.${format}`;

    if (format === 'csv') {
      const buffer = buildCsvBuffer(
        ['Category', 'Metric', 'Value'],
        [
          ['Organizations', 'Active Total', report.organizations.total],
          ['Organizations', 'Media Partners', report.organizations.mediaPartners],
          ['Organizations', 'Agencies', report.organizations.agencies],
          ['Organizations', 'Brand Clients', report.organizations.brands],
          ['Inventory', 'Total Sites', report.inventory.totalSites],
          ['Inventory', 'Listed Sites', report.inventory.listedSites],
          ['Inventory', 'Pending Approval Sites', report.inventory.pendingApprovalSites],
          ['Inventory', 'Bookable Faces', report.inventory.bookableFaces],
          ['Commercial', 'Total Campaigns', report.commercial.totalCampaigns],
          ['Commercial', 'Confirmed Bookings', report.commercial.confirmedBookings],
          ['Commercial', 'Held Bookings', report.commercial.heldBookings],
          ['Commercial', 'Requested Bookings', report.commercial.requestedBookings],
          ...report.commercial.gmvByCurrency.map((g) => [
            'GMV',
            `${g.currency} Confirmed Total`,
            g.confirmedTotal,
          ]),
          ['Compliance', 'Total POP Checks', report.compliance.totalPopChecks],
          ['Compliance', 'POP Intact %', report.compliance.popIntactPct],
          ['Compliance', 'Open Issues', report.compliance.openIssues],
          ['Compliance', 'Resolved Issues', report.compliance.resolvedIssues],
        ],
      );
      return { buffer, title, fileName, campaignId: null };
    }

    const gmvHeadline = report.commercial.gmvByCurrency[0]
      ? formatMoney(
          report.commercial.gmvByCurrency[0].confirmedTotal,
          report.commercial.gmvByCurrency[0].currency,
        )
      : 'NGN 0';

    const buffer = buildExecutivePdf({
      title,
      subtitle: `Platform Overview | ${report.organizations.total} Active Organizations | ${report.inventory.marketsCovered} Markets`,
      organizationName: auth.orgName,
      generatedAtIso: report.generatedAt,
      kpis: [
        {
          label: 'Listed Inventory',
          value: `${report.inventory.listedSites} Sites`,
          sublabel: `${report.inventory.bookableFaces} bookable faces`,
          accent: 'blue',
        },
        {
          label: 'Active Bookings',
          value: `${report.commercial.totalBookings} Total`,
          sublabel: `${report.commercial.confirmedBookings} confirmed | ${report.commercial.heldBookings} held`,
          accent: 'green',
        },
        {
          label: 'Confirmed GMV',
          value: gmvHeadline,
          sublabel: `${report.commercial.totalCampaigns} campaigns`,
          accent: 'red',
        },
        {
          label: 'POP Intact Rate',
          value: `${report.compliance.popIntactPct}%`,
          sublabel: `${report.compliance.openIssues} open issues`,
          accent: 'amber',
        },
      ],
      sectionTitle: 'GMV Rollup by Currency',
      columns: [
        { header: 'Currency', width: 90 },
        { header: 'Confirmed Subtotal', width: 145 },
        { header: 'VAT / Taxes', width: 120 },
        { header: 'Pipeline Subtotal', width: 160 },
      ],
      rows: report.commercial.gmvByCurrency.map((g) => [
        g.currency,
        formatMoney(g.confirmedSubtotal, g.currency),
        formatMoney(g.confirmedTaxes, g.currency),
        formatMoney(g.pipelineSubtotal, g.currency),
      ]),
      summaryLines: [
        `Organizations: ${report.organizations.mediaPartners} Media Partners, ${report.organizations.agencies} Agencies, ${report.organizations.brands} Brands, ${report.organizations.platform} Platform.`,
        `POP Integrity: ${report.compliance.intactChecks} intact / ${report.compliance.exceptionChecks} exception checks (${report.compliance.totalPopChecks} total).`,
      ],
    });
    return { buffer, title, fileName, campaignId: null };
  }

  async listRuns(actor: ReportingActor): Promise<ReportRunSummary[]> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor);
      const runs = await manager.getRepository(ReportRunEntity).find({
        where: { ownerOrgId: auth.organizationId },
        order: { createdAt: 'DESC' },
        take: 30,
      });
      return runs.map((r) => this.toRunSummary(r));
    });
  }

  async downloadRun(
    actor: ReportingActor,
    runId: string,
  ): Promise<{ buffer: Buffer; contentType: string; fileName: string }> {
    const record = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor);
      const run = await manager.getRepository(ReportRunEntity).findOne({
        where: { id: runId, ownerOrgId: auth.organizationId },
      });
      if (!run || !run.outputRef) {
        throw new NotFoundException('Report export not found in your organization scope.');
      }
      return run;
    });

    const params = (record.parameters ?? {}) as Record<string, unknown>;
    const format = params.format === 'csv' ? 'csv' : 'pdf';
    const fileName =
      typeof params.fileName === 'string' && params.fileName.length > 0
        ? params.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')
        : `abonten-report-${record.id.slice(0, 8)}.${format}`;
    const contentType = format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8';

    try {
      const buffer = await this.storage.read(record.outputRef!, 25 * 1024 * 1024);
      return { buffer, contentType, fileName };
    } catch {
      throw new NotFoundException('Report export artifact is no longer available in storage.');
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Scheduled Recurring Report Digests (ReportDefinitionEntity)
  // ---------------------------------------------------------------------------

  async listSchedules(actor: ReportingActor): Promise<ReportScheduleSummary[]> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor);
      const defs = await manager.getRepository(ReportDefinitionEntity).find({
        where: { ownerOrgId: auth.organizationId },
        order: { createdAt: 'DESC' },
      });
      return defs.map((d) => this.toScheduleSummary(d));
    });
  }

  async createSchedule(
    actor: ReportingActor,
    dto: CreateReportScheduleDto,
  ): Promise<ReportScheduleSummary> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor);
      this.assertCanExportKind(auth, dto.kind);

      let campaignName: string | null = null;
      if (dto.campaignId) {
        const rows = await manager.query<Array<{ id: string; name: string }>>(
          `
          SELECT id, name FROM campaigns
          WHERE id::text = $1::text
            AND (
              $2 = 'platform'
              OR ($2 = 'agency' AND organization_id::text = $3::text)
              OR ($2 = 'brand' AND client_org_id::text = $3::text)
            )
          `,
          [dto.campaignId, auth.orgType, auth.organizationId],
        );
        if (rows.length === 0) {
          throw new NotFoundException('Campaign not found in your organization scope.');
        }
        campaignName = rows[0].name;
      }

      const repo = manager.getRepository(ReportDefinitionEntity);
      const saved = await repo.save(
        repo.create({
          ownerOrgId: auth.organizationId,
          kind: dto.kind,
          schedule: CADENCE_CRON[dto.cadence],
          parameters: {
            format: dto.format,
            cadence: dto.cadence,
            title: dto.title.trim(),
            campaignId: dto.campaignId ?? null,
            campaignName,
            recipients: dto.recipients ?? [],
          },
        }),
      );

      await this.writeAudit(
        manager,
        actor,
        'report.schedule_created',
        'report_definition',
        saved.id,
        null,
        {
          kind: dto.kind,
          format: dto.format,
          cadence: dto.cadence,
          title: dto.title.trim(),
          campaignId: dto.campaignId ?? null,
        },
      );

      return this.toScheduleSummary(saved);
    });
  }

  async deleteSchedule(actor: ReportingActor, id: string): Promise<{ deleted: true; id: string }> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor);
      const repo = manager.getRepository(ReportDefinitionEntity);
      const existing = await repo.findOne({
        where: { id, ownerOrgId: auth.organizationId },
      });
      if (!existing) {
        throw new NotFoundException('Report schedule not found in your organization scope.');
      }
      await repo.delete({ id: existing.id, ownerOrgId: auth.organizationId });
      await this.writeAudit(
        manager,
        actor,
        'report.schedule_deleted',
        'report_definition',
        existing.id,
        { kind: existing.kind, schedule: existing.schedule },
        null,
      );
      return { deleted: true, id: existing.id };
    });
  }

  private toRunSummary(run: ReportRunEntity): ReportRunSummary {
    const params = (run.parameters ?? {}) as Record<string, unknown>;
    const kind =
      params.kind === 'partner_utilization' || params.kind === 'marketplace_analytics'
        ? params.kind
        : 'campaign_delivery';
    const format: ReportFormat = params.format === 'csv' ? 'csv' : 'pdf';
    return {
      id: run.id,
      definitionId: run.definitionId ?? null,
      ownerOrgId: run.ownerOrgId ?? '',
      kind,
      format,
      title: typeof params.title === 'string' ? params.title : `Report ${run.id.slice(0, 8)}`,
      fileName:
        typeof params.fileName === 'string'
          ? params.fileName
          : `abonten-report-${run.id.slice(0, 8)}.${format}`,
      status: run.status ?? 'completed',
      byteSize: typeof params.byteSize === 'number' ? params.byteSize : 0,
      campaignId: typeof params.campaignId === 'string' ? params.campaignId : null,
      downloadUrl: `/api/reporting/runs/${run.id}/download`,
      startedAt: isoDate(run.startedAt),
      finishedAt: isoDate(run.finishedAt),
      createdAt: isoDate(run.createdAt) ?? new Date().toISOString(),
    };
  }

  private toScheduleSummary(def: ReportDefinitionEntity): ReportScheduleSummary {
    const params = (def.parameters ?? {}) as Record<string, unknown>;
    const kind: ReportKind =
      def.kind === 'partner_utilization' || def.kind === 'marketplace_analytics'
        ? def.kind
        : 'campaign_delivery';
    const format: ReportFormat = params.format === 'csv' ? 'csv' : 'pdf';
    const cadence: ReportScheduleCadence =
      params.cadence === 'daily' || params.cadence === 'weekly' || params.cadence === 'monthly'
        ? params.cadence
        : cronToCadence(def.schedule);
    return {
      id: def.id,
      ownerOrgId: def.ownerOrgId ?? '',
      kind,
      format,
      cadence,
      schedule: def.schedule ?? CADENCE_CRON[cadence],
      title: typeof params.title === 'string' ? params.title : `${kind} digest`,
      campaignId: typeof params.campaignId === 'string' ? params.campaignId : null,
      campaignName: typeof params.campaignName === 'string' ? params.campaignName : null,
      recipients: Array.isArray(params.recipients)
        ? params.recipients.filter((r): r is string => typeof r === 'string')
        : [],
      lastRunAt: isoDate(def.lastRunAt),
      createdAt: isoDate(def.createdAt) ?? new Date().toISOString(),
    };
  }
}

export { ACTIVE_BOOKING_STATUSES };
