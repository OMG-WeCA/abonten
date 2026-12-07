import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { EntityManager } from 'typeorm';
import type {
  AdminBillboardDetail,
  AdminBillboardListItem,
  AdminBillboardListResponse,
  AdminSiteLifecycleStatus,
  AdminSiteModerationAction,
  PlatformAiUsageSummaryResponse,
  PlatformAuditLogItem,
  PlatformAuditLogListResponse,
  PlatformMarketsAndFxResponse,
  PlatformNegotiatedRateEligibleSite,
  PlatformNegotiatedRateItem,
  PlatformNegotiatedRatesResponse,
  PlatformOrganizationItem,
  PlatformOverviewResponse,
} from '@abonten/contracts/platform-admin';
import { MembershipEntity } from '../auth/entities/membership.entity';
import { UserCapabilityOverrideEntity } from '../auth/entities/user-capability-override.entity';
import { UserEntity } from '../auth/entities/user.entity';
import { CapabilityResolverService } from '../capabilities/capability-resolver.service';
import { Capability } from '../capabilities/capability.enum';
import type { OrganizationRole } from '../capabilities/organization-roles';
import { AiUsageService } from '../common/ai-usage.service';
import { DatabaseService } from '../common/database.service';
import { AuditLogEntity } from '../common/entities/audit-log.entity';
import { BillboardSiteEntity } from '../common/entities/billboard-site.entity';
import { MarketEntity } from '../common/entities/market.entity';
import { OrganizationEntity } from '../common/entities/organization.entity';
import { RateCardEntity } from '../common/entities/rate-card.entity';
import { ExchangeRatesService } from '../inventory/exchange-rates.service';
import { NotificationsService } from '../notifications/notifications.service';
import { buildCsvBuffer } from '../reporting/pdf-report.builder';
import type {
  AdminAuditLogsQueryDto,
  AdminBillboardsQueryDto,
  BulkModerateBillboardsDto,
  CreateAdminMarketDto,
  CreateNegotiatedRateDto,
  ModerateBillboardStatusDto,
  RevokeNegotiatedRateDto,
  UpdateAdminBillboardDto,
  UpdateOrganizationAiVoiceDto,
  UpdateOrganizationStatusDto,
} from './dto/platform-control-plane.dto';

export interface PlatformAdminActor {
  userId: string;
  organizationId: string;
  ip?: string;
}

interface AuthorizedPlatformAdmin {
  userId: string;
  userName: string;
  organizationId: string;
  caps: Set<Capability>;
}

const ACTION_TARGET_STATUS: Record<AdminSiteModerationAction, AdminSiteLifecycleStatus> = {
  approve_list: 'listed',
  reject: 'rejected',
  suspend: 'suspended',
  reinstate: 'listed',
  decommission: 'decommissioned',
};

const ACTION_AUDIT_NAME: Record<AdminSiteModerationAction, string> = {
  approve_list: 'site.approved_listed',
  reject: 'site.rejected',
  suspend: 'site.suspended',
  reinstate: 'site.reinstated',
  decommission: 'site.decommissioned',
};

function isoDate(value: Date | string | null | undefined): string {
  if (!value) return new Date().toISOString();
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function isoDateOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function roundPct(num: number, den: number): number {
  if (den <= 0) return 0;
  return Math.round((num / den) * 1000) / 10;
}

function defaultCurrencyForCountry(country: string): string {
  const c = country.toLowerCase();
  if (c === 'ghana' || c === 'gh') return 'GHS';
  if (c === 'cameroon' || c === 'cm') return 'XAF';
  if (c === 'benin' || c === 'bj' || c.includes('ivoire') || c === 'ci') return 'XOF';
  return 'NGN';
}

@Injectable()
export class PlatformControlPlaneService {
  constructor(
    private readonly db: DatabaseService,
    private readonly capabilities: CapabilityResolverService,
    private readonly fx: ExchangeRatesService,
    @Optional() private readonly aiUsage?: AiUsageService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private async authorize(
    manager: EntityManager,
    actor: PlatformAdminActor,
    extraCap?: Capability,
  ): Promise<AuthorizedPlatformAdmin> {
    if (!isUUID(actor.userId) || !isUUID(actor.organizationId)) {
      throw new ForbiddenException('Platform administration privileges required.');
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
    if (!org || !membership || !user || org.type !== 'platform') {
      throw new ForbiddenException('Platform administration privileges required.');
    }
    const overrides = await manager.getRepository(UserCapabilityOverrideEntity).find({
      where: { userId: actor.userId, organizationId: actor.organizationId },
    });
    const caps = this.capabilities.resolveScoped(
      membership.role as OrganizationRole,
      overrides,
      org.type,
    );
    if (!caps.has(Capability.PLATFORM_ADMIN) && (!extraCap || !caps.has(extraCap))) {
      throw new ForbiddenException('Platform administration privileges required.');
    }
    return {
      userId: user.id,
      userName: user.name,
      organizationId: org.id,
      caps,
    };
  }

  private async writeAudit(
    manager: EntityManager,
    actor: PlatformAdminActor,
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
  // 1. Super Admin Command Center Overview (/dashboard)
  // ---------------------------------------------------------------------------

  async getOverview(actor: PlatformAdminActor): Promise<PlatformOverviewResponse> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor);
      const generatedAt = new Date().toISOString();

      const [inv] = await manager.query<
        Array<{
          total_sites: string;
          listed_sites: string;
          pending_review_sites: string;
          draft_sites: string;
          rejected_sites: string;
          suspended_sites: string;
          decommissioned_sites: string;
          total_faces: string;
          bookable_faces: string;
        }>
      >(`
        SELECT
          COUNT(DISTINCT s.id)::text AS total_sites,
          COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'listed')::text AS listed_sites,
          COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'pending_review')::text AS pending_review_sites,
          COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'draft')::text AS draft_sites,
          COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'rejected')::text AS rejected_sites,
          COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'suspended')::text AS suspended_sites,
          COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'decommissioned')::text AS decommissioned_sites,
          COUNT(f.id)::text AS total_faces,
          COUNT(f.id) FILTER (WHERE f.bookable = TRUE)::text AS bookable_faces
        FROM billboard_sites s
        LEFT JOIN site_faces f ON f.site_id::text = s.id::text
        WHERE s.demo_agency_id IS NULL AND s.research_agency_id IS NULL
      `);

      const [orgs] = await manager.query<
        Array<{
          total: string;
          active: string;
          suspended: string;
          media_partners: string;
          agencies: string;
          brands: string;
          platform: string;
        }>
      >(`
        SELECT
          COUNT(*)::text AS total,
          COUNT(*) FILTER (WHERE status = 'active')::text AS active,
          COUNT(*) FILTER (WHERE status <> 'active')::text AS suspended,
          COUNT(*) FILTER (WHERE type = 'media_partner')::text AS media_partners,
          COUNT(*) FILTER (WHERE type = 'agency')::text AS agencies,
          COUNT(*) FILTER (WHERE type = 'brand')::text AS brands,
          COUNT(*) FILTER (WHERE type = 'platform')::text AS platform
        FROM organizations
      `);

      const [comm] = await manager.query<
        Array<{
          total_campaigns: string;
          total_bookings: string;
          confirmed_bookings: string;
          held_bookings: string;
          requested_bookings: string;
        }>
      >(`
        SELECT
          (SELECT COUNT(*) FROM campaigns)::text AS total_campaigns,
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

      const [comp] = await manager.query<
        Array<{
          total_pop: string;
          intact_pop: string;
          open_issues: string;
          resolved_issues: string;
          breached_sla: string;
        }>
      >(`
        SELECT
          (SELECT COUNT(*) FROM proofs_of_performance)::text AS total_pop,
          (SELECT COUNT(*) FROM proofs_of_performance WHERE status = 'intact')::text AS intact_pop,
          (SELECT COUNT(*) FROM issues WHERE status NOT IN ('resolved', 'closed'))::text AS open_issues,
          (SELECT COUNT(*) FROM issues WHERE status IN ('resolved', 'closed'))::text AS resolved_issues,
          (SELECT COUNT(*) FROM issues WHERE status NOT IN ('resolved', 'closed') AND due_at IS NOT NULL AND due_at < NOW())::text AS breached_sla
      `);

      const pendingRows = await manager.query<
        Array<{
          id: string;
          code: string;
          name: string;
          city: string | null;
          country: string;
          format: string;
          width: number | null;
          height: number | null;
          units: string | null;
          organization_id: string;
          partner_org_name: string;
          created_at: Date | string;
        }>
      >(`
        SELECT
          s.id, s.code, s.name, s.city, s.country, s.format,
          s.width, s.height, s.units, s.organization_id,
          o.name AS partner_org_name, s.created_at
        FROM billboard_sites s
        INNER JOIN organizations o ON o.id::text = s.organization_id::text
        WHERE s.status = 'pending_review'
          AND s.demo_agency_id IS NULL AND s.research_agency_id IS NULL
        ORDER BY s.created_at DESC
        LIMIT 8
      `);

      const openIssueRows = await manager.query<
        Array<{
          id: string;
          campaign_id: string | null;
          campaign_name: string | null;
          booking_id: string | null;
          site_code: string | null;
          site_name: string | null;
          partner_org_name: string | null;
          type: string;
          severity: string | null;
          status: string;
          summary: string | null;
          due_at: Date | string | null;
          created_at: Date | string;
        }>
      >(`
        SELECT
          i.id, i.campaign_id, c.name AS campaign_name, i.booking_id,
          s.code AS site_code, s.name AS site_name, partner.name AS partner_org_name,
          i.type, i.severity, i.status, i.summary, i.due_at, i.created_at
        FROM issues i
        LEFT JOIN campaigns c ON c.id::text = i.campaign_id::text
        LEFT JOIN bookings b ON b.id::text = i.booking_id::text
        LEFT JOIN site_faces f ON f.id::text = b.face_id::text
        LEFT JOIN billboard_sites s ON s.id::text = f.site_id::text
        LEFT JOIN organizations partner ON partner.id::text = COALESCE(i.owner_org_id, s.organization_id)::text
        WHERE i.status NOT IN ('resolved', 'closed')
        ORDER BY i.due_at ASC NULLS LAST, i.created_at DESC
        LIMIT 8
      `);

      const marketRows = await manager.query<
        Array<{
          city: string;
          country: string;
          total_sites: string;
          listed_sites: string;
          pending_sites: string;
          suspended_sites: string;
          draft_sites: string;
          bookable_faces: string;
        }>
      >(`
        SELECT
          COALESCE(s.city, 'Unknown') AS city,
          s.country,
          COUNT(DISTINCT s.id)::text AS total_sites,
          COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'listed')::text AS listed_sites,
          COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'pending_review')::text AS pending_sites,
          COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'suspended')::text AS suspended_sites,
          COUNT(DISTINCT s.id) FILTER (WHERE s.status = 'draft')::text AS draft_sites,
          COUNT(f.id) FILTER (WHERE f.bookable = TRUE)::text AS bookable_faces
        FROM billboard_sites s
        LEFT JOIN site_faces f ON f.site_id::text = s.id::text
        WHERE s.demo_agency_id IS NULL AND s.research_agency_id IS NULL
        GROUP BY COALESCE(s.city, 'Unknown'), s.country
        ORDER BY COUNT(DISTINCT s.id) DESC, COALESCE(s.city, 'Unknown') ASC
        LIMIT 12
      `);

      const recentAuditLogs = await this.fetchAuditLogItems(manager, '', [], 10, 0);

      const totalPop = Number(comp?.total_pop ?? 0);
      const intactPop = Number(comp?.intact_pop ?? 0);

      return {
        generatedAt,
        inventory: {
          totalSites: Number(inv?.total_sites ?? 0),
          listedSites: Number(inv?.listed_sites ?? 0),
          pendingReviewSites: Number(inv?.pending_review_sites ?? 0),
          draftSites: Number(inv?.draft_sites ?? 0),
          rejectedSites: Number(inv?.rejected_sites ?? 0),
          suspendedSites: Number(inv?.suspended_sites ?? 0),
          decommissionedSites: Number(inv?.decommissioned_sites ?? 0),
          totalFaces: Number(inv?.total_faces ?? 0),
          bookableFaces: Number(inv?.bookable_faces ?? 0),
        },
        organizations: {
          total: Number(orgs?.total ?? 0),
          active: Number(orgs?.active ?? 0),
          suspended: Number(orgs?.suspended ?? 0),
          mediaPartners: Number(orgs?.media_partners ?? 0),
          agencies: Number(orgs?.agencies ?? 0),
          brands: Number(orgs?.brands ?? 0),
          platform: Number(orgs?.platform ?? 0),
        },
        commercial: {
          totalCampaigns: Number(comm?.total_campaigns ?? 0),
          totalBookings: Number(comm?.total_bookings ?? 0),
          confirmedBookings: Number(comm?.confirmed_bookings ?? 0),
          heldBookings: Number(comm?.held_bookings ?? 0),
          requestedBookings: Number(comm?.requested_bookings ?? 0),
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
          popIntactPct: roundPct(intactPop, totalPop),
          openIssues: Number(comp?.open_issues ?? 0),
          resolvedIssues: Number(comp?.resolved_issues ?? 0),
          breachedSlaIssues: Number(comp?.breached_sla ?? 0),
        },
        pendingReviewQueue: pendingRows.map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          city: r.city ?? 'Unknown',
          country: r.country,
          format: r.format,
          dimensions:
            r.width && r.height ? `${r.width}×${r.height}${r.units ?? 'm'}` : 'Unspecified',
          partnerOrgId: r.organization_id,
          partnerOrgName: r.partner_org_name,
          createdAt: isoDate(r.created_at),
        })),
        openSlaIssues: openIssueRows.map((i) => ({
          id: i.id,
          campaignId: i.campaign_id,
          campaignName: i.campaign_name,
          bookingId: i.booking_id,
          siteCode: i.site_code,
          siteName: i.site_name,
          partnerOrgName: i.partner_org_name,
          type: i.type,
          severity: i.severity ?? 'medium',
          status: i.status,
          summary: i.summary ?? i.type,
          dueAt: isoDateOrNull(i.due_at),
          createdAt: isoDate(i.created_at),
        })),
        marketCoverage: marketRows.map((m) => ({
          city: m.city,
          country: m.country,
          totalSites: Number(m.total_sites),
          listedSites: Number(m.listed_sites),
          pendingSites: Number(m.pending_sites),
          suspendedSites: Number(m.suspended_sites),
          draftSites: Number(m.draft_sites),
          bookableFaces: Number(m.bookable_faces),
        })),
        recentAuditLogs,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 2. Global Billboards Explorer, Inspector & Management (/admin/inventory)
  // ---------------------------------------------------------------------------

  async listBillboards(
    actor: PlatformAdminActor,
    query: AdminBillboardsQueryDto,
  ): Promise<AdminBillboardListResponse> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor);
      const page = query.page ?? 1;
      const limit = query.limit ?? 25;
      const offset = (page - 1) * limit;

      const conditions: string[] = [
        's.demo_agency_id IS NULL',
        's.research_agency_id IS NULL',
      ];
      const params: unknown[] = [];

      if (query.status && query.status !== 'all') {
        params.push(query.status);
        conditions.push(`s.status = $${params.length}`);
      }
      if (query.city && query.city !== 'all') {
        params.push(query.city);
        conditions.push(`LOWER(COALESCE(s.city, '')) = LOWER($${params.length})`);
      }
      if (query.country && query.country !== 'all') {
        params.push(query.country);
        conditions.push(`LOWER(s.country) = LOWER($${params.length})`);
      }
      if (query.format && query.format !== 'all') {
        params.push(query.format);
        conditions.push(`LOWER(s.format) = LOWER($${params.length})`);
      }
      if (query.organizationId) {
        params.push(query.organizationId);
        conditions.push(`s.organization_id::text = $${params.length}::text`);
      }
      if (query.search && query.search.trim().length > 0) {
        params.push(`%${query.search.trim()}%`);
        const pIdx = params.length;
        conditions.push(
          `(s.code ILIKE $${pIdx} OR s.name ILIKE $${pIdx} OR COALESCE(s.address, '') ILIKE $${pIdx} OR COALESCE(s.city, '') ILIKE $${pIdx} OR COALESCE(s.permit_ref, '') ILIKE $${pIdx} OR o.name ILIKE $${pIdx})`,
        );
      }

      const whereSql = conditions.join(' AND ');

      // Status counts across all real sites (unfiltered by status so pills always show global counts)
      const statusRows = await manager.query<Array<{ status: string; cnt: string }>>(`
        SELECT status, COUNT(*)::text AS cnt
        FROM billboard_sites
        WHERE demo_agency_id IS NULL AND research_agency_id IS NULL
        GROUP BY status
      `);
      const statusCounts: Record<string, number> = { all: 0 };
      for (const r of statusRows) {
        const n = Number(r.cnt);
        statusCounts[r.status] = n;
        statusCounts.all += n;
      }

      // Filter facets
      const [cityRows, countryRows, formatRows, partnerRows] = await Promise.all([
        manager.query<Array<{ city: string }>>(`
          SELECT DISTINCT city FROM billboard_sites
          WHERE demo_agency_id IS NULL AND research_agency_id IS NULL AND city IS NOT NULL AND city <> ''
          ORDER BY city ASC
        `),
        manager.query<Array<{ country: string }>>(`
          SELECT DISTINCT country FROM billboard_sites
          WHERE demo_agency_id IS NULL AND research_agency_id IS NULL AND country IS NOT NULL AND country <> ''
          ORDER BY country ASC
        `),
        manager.query<Array<{ format: string }>>(`
          SELECT DISTINCT format FROM billboard_sites
          WHERE demo_agency_id IS NULL AND research_agency_id IS NULL AND format IS NOT NULL AND format <> ''
          ORDER BY format ASC
        `),
        manager.query<Array<{ id: string; name: string }>>(`
          SELECT DISTINCT o.id, o.name
          FROM organizations o
          INNER JOIN billboard_sites s ON s.organization_id::text = o.id::text
          WHERE s.demo_agency_id IS NULL AND s.research_agency_id IS NULL
          ORDER BY o.name ASC
        `),
      ]);

      const [countRow] = await manager.query<Array<{ total: string }>>(
        `
        SELECT COUNT(*)::text AS total
        FROM billboard_sites s
        INNER JOIN organizations o ON o.id::text = s.organization_id::text
        WHERE ${whereSql}
        `,
        params,
      );

      const listParams = [...params, limit, offset];
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;

      const rows = await manager.query<
        Array<{
          id: string;
          code: string;
          name: string;
          type: string;
          format: string;
          sub_format: string | null;
          city: string | null;
          region: string | null;
          country: string;
          address: string | null;
          latitude: number;
          longitude: number;
          width: number | null;
          height: number | null;
          area: number | null;
          units: string | null;
          illumination_type: string;
          illumination_hours: string | null;
          permit_ref: string | null;
          status: string;
          rejection_reason: string | null;
          organization_id: string;
          partner_org_name: string;
          face_count: string;
          bookable_face_count: string;
          active_booking_count: string;
          confirmed_booking_count: string;
          pop_count: string;
          open_issue_count: string;
          sample_rate_monthly: number | null;
          sample_currency: string | null;
          created_at: Date | string;
          updated_at: Date | string;
        }>
      >(
        `
        SELECT
          s.id, s.code, s.name, s.type, s.format, s.sub_format,
          s.city, s.region, s.country, s.address, s.latitude, s.longitude,
          s.width, s.height, s.area, s.units, s.illumination_type, s.illumination_hours,
          s.permit_ref, s.status, s.rejection_reason, s.organization_id,
          o.name AS partner_org_name,
          COALESCE(fc.face_count, 0)::text AS face_count,
          COALESCE(fc.bookable_face_count, 0)::text AS bookable_face_count,
          COALESCE(bs.active_booking_count, 0)::text AS active_booking_count,
          COALESCE(bs.confirmed_booking_count, 0)::text AS confirmed_booking_count,
          COALESCE(bs.pop_count, 0)::text AS pop_count,
          COALESCE(bs.open_issue_count, 0)::text AS open_issue_count,
          rc.per_month AS sample_rate_monthly,
          rc.currency AS sample_currency,
          s.created_at, s.updated_at
        FROM billboard_sites s
        INNER JOIN organizations o ON o.id::text = s.organization_id::text
        LEFT JOIN LATERAL (
          SELECT
            COUNT(*) AS face_count,
            COUNT(*) FILTER (WHERE bookable = TRUE) AS bookable_face_count
          FROM site_faces
          WHERE site_id::text = s.id::text
        ) fc ON TRUE
        LEFT JOIN LATERAL (
          SELECT
            COUNT(DISTINCT b.id) FILTER (WHERE b.status IN ('requested', 'held', 'confirmed')) AS active_booking_count,
            COUNT(DISTINCT b.id) FILTER (WHERE b.status = 'confirmed') AS confirmed_booking_count,
            COUNT(DISTINCT pop.id) AS pop_count,
            COUNT(DISTINCT iss.id) FILTER (WHERE iss.status NOT IN ('resolved', 'closed')) AS open_issue_count
          FROM site_faces f
          LEFT JOIN bookings b ON b.face_id::text = f.id::text
          LEFT JOIN proofs_of_performance pop ON pop.booking_id::text = b.id::text
          LEFT JOIN issues iss ON iss.booking_id::text = b.id::text
          WHERE f.site_id::text = s.id::text
        ) bs ON TRUE
        LEFT JOIN LATERAL (
          SELECT
            currency,
            NULLIF((rates->>'perMonth'), '')::double precision AS per_month
          FROM rate_cards
          WHERE site_id::text = s.id::text
          ORDER BY created_at DESC
          LIMIT 1
        ) rc ON TRUE
        WHERE ${whereSql}
        ORDER BY
          CASE s.status
            WHEN 'pending_review' THEN 0
            WHEN 'suspended' THEN 1
            WHEN 'rejected' THEN 2
            WHEN 'listed' THEN 3
            WHEN 'draft' THEN 4
            ELSE 5
          END ASC,
          COALESCE(bs.active_booking_count, 0) DESC,
          s.code ASC
        LIMIT $${limitIdx} OFFSET $${offsetIdx}
        `,
        listParams,
      );

      return {
        total: Number(countRow?.total ?? 0),
        page,
        limit,
        statusCounts,
        filterOptions: {
          cities: cityRows.map((r) => r.city),
          countries: countryRows.map((r) => r.country),
          formats: formatRows.map((r) => r.format),
          partners: partnerRows,
        },
        items: rows.map((r) => this.mapBillboardListRow(r)),
      };
    });
  }

  async exportBillboardsCsv(
    actor: PlatformAdminActor,
    query: AdminBillboardsQueryDto,
  ): Promise<Buffer> {
    const data = await this.listBillboards(actor, { ...query, page: 1, limit: 100 });
    return buildCsvBuffer(
      [
        'Site Code',
        'Name',
        'Partner',
        'Status',
        'Format',
        'City',
        'Country',
        'Dimensions',
        'Permit Ref',
        'Faces',
        'Bookable Faces',
        'Active Bookings',
        'POP Checks',
        'Open Issues',
        'Monthly Rate',
        'Currency',
      ],
      data.items.map((i) => [
        i.code,
        i.name,
        i.partnerOrgName,
        i.status,
        i.format,
        i.city,
        i.country,
        i.width && i.height ? `${i.width}x${i.height}${i.units ?? 'm'}` : '',
        i.permitRef ?? '',
        i.faceCount,
        i.bookableFaceCount,
        i.activeBookingCount,
        i.popCount,
        i.openIssueCount,
        i.sampleRateMonthly ?? '',
        i.sampleCurrency,
      ]),
    );
  }

  async getBillboardDetail(
    actor: PlatformAdminActor,
    siteId: string,
  ): Promise<AdminBillboardDetail> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor);
      return this.loadBillboardDetail(manager, siteId);
    });
  }

  async updateBillboard(
    actor: PlatformAdminActor,
    siteId: string,
    dto: UpdateAdminBillboardDto,
  ): Promise<AdminBillboardDetail> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor);
      const repo = manager.getRepository(BillboardSiteEntity);
      const site = await repo.findOne({ where: { id: siteId } });
      if (!site || site.demoAgencyId || site.researchAgencyId) {
        throw new NotFoundException('Billboard site not found.');
      }

      const before: Record<string, unknown> = {
        name: site.name,
        address: site.address ?? null,
        city: site.city ?? null,
        region: site.region ?? null,
        permitRef: site.permitRef ?? null,
        illuminationHours: site.illuminationHours ?? null,
        description: site.description ?? null,
      };

      const nullableText = (val: string): string | undefined =>
        (val.trim() || null) as unknown as string | undefined;

      if (dto.name !== undefined) site.name = dto.name.trim();
      if (dto.address !== undefined) site.address = nullableText(dto.address);
      if (dto.city !== undefined) site.city = nullableText(dto.city);
      if (dto.region !== undefined) site.region = nullableText(dto.region);
      if (dto.permitRef !== undefined) site.permitRef = nullableText(dto.permitRef);
      if (dto.illuminationHours !== undefined) {
        site.illuminationHours = nullableText(dto.illuminationHours);
      }
      if (dto.description !== undefined) site.description = nullableText(dto.description);

      await repo.save(site);

      await this.writeAudit(manager, actor, 'site.admin_updated', 'billboard_site', site.id, before, {
        name: site.name,
        address: site.address ?? null,
        city: site.city ?? null,
        region: site.region ?? null,
        permitRef: site.permitRef ?? null,
        illuminationHours: site.illuminationHours ?? null,
        description: site.description ?? null,
      });

      return this.loadBillboardDetail(manager, site.id);
    });
  }

  async moderateBillboardStatus(
    actor: PlatformAdminActor,
    siteId: string,
    dto: ModerateBillboardStatusDto,
  ): Promise<AdminBillboardDetail> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor);
      await this.applySiteModeration(manager, actor, siteId, dto.action, dto.reason);
      return this.loadBillboardDetail(manager, siteId);
    });
  }

  async bulkModerateBillboards(
    actor: PlatformAdminActor,
    dto: BulkModerateBillboardsDto,
  ): Promise<{ updatedCount: number; siteIds: string[]; targetStatus: AdminSiteLifecycleStatus }> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor);
      const uniqueIds = Array.from(new Set(dto.siteIds));
      const updatedIds: string[] = [];
      for (const id of uniqueIds) {
        await this.applySiteModeration(manager, actor, id, dto.action, dto.reason);
        updatedIds.push(id);
      }
      return {
        updatedCount: updatedIds.length,
        siteIds: updatedIds,
        targetStatus: ACTION_TARGET_STATUS[dto.action],
      };
    });
  }

  private async applySiteModeration(
    manager: EntityManager,
    actor: PlatformAdminActor,
    siteId: string,
    action: AdminSiteModerationAction,
    reason?: string,
  ): Promise<void> {
    if ((action === 'reject' || action === 'suspend') && (!reason || reason.trim().length < 3)) {
      throw new BadRequestException('Please provide a brief moderation reason (at least 3 characters).');
    }
    const repo = manager.getRepository(BillboardSiteEntity);
    const site = await repo.findOne({ where: { id: siteId } });
    if (!site || site.demoAgencyId || site.researchAgencyId) {
      throw new NotFoundException(`Billboard site ${siteId} not found.`);
    }

    const prevStatus = site.status;
    const prevReason = site.rejectionReason ?? null;
    const nextStatus = ACTION_TARGET_STATUS[action];
    const cleanReason = reason?.trim() || null;

    site.status = nextStatus;
    if (action === 'reject' || action === 'suspend') {
      site.rejectionReason = cleanReason;
    } else if (action === 'approve_list' || action === 'reinstate') {
      site.rejectionReason = null;
    }
    await repo.save(site);

    await this.writeAudit(
      manager,
      actor,
      ACTION_AUDIT_NAME[action],
      'billboard_site',
      site.id,
      { status: prevStatus, rejectionReason: prevReason },
      { status: nextStatus, rejectionReason: site.rejectionReason ?? null, code: site.code },
    );
  }

  private async loadBillboardDetail(
    manager: EntityManager,
    siteId: string,
  ): Promise<AdminBillboardDetail> {
    const [row] = await manager.query<
      Array<{
        id: string;
        code: string;
        name: string;
        type: string;
        format: string;
        sub_format: string | null;
        city: string | null;
        region: string | null;
        country: string;
        address: string | null;
        latitude: number;
        longitude: number;
        width: number | null;
        height: number | null;
        area: number | null;
        units: string | null;
        illumination_type: string;
        illumination_hours: string | null;
        permit_ref: string | null;
        permit_expires_at: Date | string | null;
        description: string | null;
        orientation_deg: number | null;
        viewing_distance: number | null;
        elevation: number | null;
        status: string;
        rejection_reason: string | null;
        organization_id: string;
        partner_org_name: string;
        face_count: string;
        bookable_face_count: string;
        active_booking_count: string;
        confirmed_booking_count: string;
        pop_count: string;
        open_issue_count: string;
        sample_rate_monthly: number | null;
        sample_currency: string | null;
        created_at: Date | string;
        updated_at: Date | string;
      }>
    >(
      `
      SELECT
        s.id, s.code, s.name, s.type, s.format, s.sub_format,
        s.city, s.region, s.country, s.address, s.latitude, s.longitude,
        s.width, s.height, s.area, s.units, s.illumination_type, s.illumination_hours,
        s.permit_ref, s.permit_expires_at, s.description, s.orientation_deg,
        s.viewing_distance, s.elevation, s.status, s.rejection_reason,
        s.organization_id, o.name AS partner_org_name,
        (SELECT COUNT(*) FROM site_faces WHERE site_id::text = s.id::text)::text AS face_count,
        (SELECT COUNT(*) FROM site_faces WHERE site_id::text = s.id::text AND bookable = TRUE)::text AS bookable_face_count,
        COALESCE(bs.active_booking_count, 0)::text AS active_booking_count,
        COALESCE(bs.confirmed_booking_count, 0)::text AS confirmed_booking_count,
        COALESCE(bs.pop_count, 0)::text AS pop_count,
        COALESCE(bs.open_issue_count, 0)::text AS open_issue_count,
        rc.per_month AS sample_rate_monthly,
        rc.currency AS sample_currency,
        s.created_at, s.updated_at
      FROM billboard_sites s
      INNER JOIN organizations o ON o.id::text = s.organization_id::text
      LEFT JOIN LATERAL (
        SELECT
          COUNT(DISTINCT b.id) FILTER (WHERE b.status IN ('requested', 'held', 'confirmed')) AS active_booking_count,
          COUNT(DISTINCT b.id) FILTER (WHERE b.status = 'confirmed') AS confirmed_booking_count,
          COUNT(DISTINCT pop.id) AS pop_count,
          COUNT(DISTINCT iss.id) FILTER (WHERE iss.status NOT IN ('resolved', 'closed')) AS open_issue_count
        FROM site_faces f
        LEFT JOIN bookings b ON b.face_id::text = f.id::text
        LEFT JOIN proofs_of_performance pop ON pop.booking_id::text = b.id::text
        LEFT JOIN issues iss ON iss.booking_id::text = b.id::text
        WHERE f.site_id::text = s.id::text
      ) bs ON TRUE
      LEFT JOIN LATERAL (
        SELECT currency, NULLIF((rates->>'perMonth'), '')::double precision AS per_month
        FROM rate_cards
        WHERE site_id::text = s.id::text
        ORDER BY created_at DESC
        LIMIT 1
      ) rc ON TRUE
      WHERE s.id::text = $1::text
        AND s.demo_agency_id IS NULL AND s.research_agency_id IS NULL
      `,
      [siteId],
    );

    if (!row) {
      throw new NotFoundException('Billboard site not found.');
    }

    const [faces, rateCards, recentBookings, recentAuditLogs] = await Promise.all([
      manager.query<
        Array<{
          id: string;
          face_label: string;
          width: number;
          height: number;
          area: number;
          units: string;
          bookable: boolean;
          pixel_width: number | null;
          pixel_height: number | null;
          spot_length_seconds: number | null;
          loop_length_seconds: number | null;
          spots_per_loop: number | null;
        }>
      >(
        `
        SELECT id, face_label, width, height, area, units, bookable,
               pixel_width, pixel_height, spot_length_seconds, loop_length_seconds, spots_per_loop
        FROM site_faces
        WHERE site_id::text = $1::text
        ORDER BY face_label ASC
        `,
        [siteId],
      ),
      manager.query<
        Array<{
          id: string;
          face_id: string | null;
          currency: string;
          rates: { perDay?: number; perWeek?: number; perMonth?: number } | null;
          min_booking_days: number | null;
          effective_from: Date | string;
        }>
      >(
        `
        SELECT id, face_id, currency, rates, min_booking_days, effective_from
        FROM rate_cards
        WHERE site_id::text = $1::text
        ORDER BY effective_from DESC
        LIMIT 10
        `,
        [siteId],
      ),
      manager.query<
        Array<{
          id: string;
          status: string;
          start_date: string | Date;
          end_date: string | Date;
          rate: number | null;
          currency: string | null;
          campaign_name: string | null;
          agency_org_name: string | null;
        }>
      >(
        `
        SELECT
          b.id, b.status, b.start_date, b.end_date, b.rate, b.currency,
          c.name AS campaign_name, agency.name AS agency_org_name
        FROM bookings b
        INNER JOIN site_faces f ON f.id::text = b.face_id::text
        LEFT JOIN campaign_items ci ON ci.id::text = b.campaign_item_id::text
        LEFT JOIN campaigns c ON c.id::text = ci.campaign_id::text
        LEFT JOIN organizations agency ON agency.id::text = c.organization_id::text
        WHERE f.site_id::text = $1::text
        ORDER BY b.created_at DESC
        LIMIT 8
        `,
        [siteId],
      ),
      this.fetchAuditLogItems(manager, 'a.entity_id::text = $1::text', [siteId], 10, 0),
    ]);

    return {
      ...this.mapBillboardListRow(row),
      description: row.description,
      orientationDeg: row.orientation_deg,
      viewingDistance: row.viewing_distance,
      elevation: row.elevation,
      permitExpiresAt: isoDateOrNull(row.permit_expires_at),
      faces: faces.map((f) => ({
        id: f.id,
        faceLabel: f.face_label,
        width: Number(f.width),
        height: Number(f.height),
        area: Number(f.area),
        units: f.units,
        bookable: Boolean(f.bookable),
        pixelWidth: f.pixel_width,
        pixelHeight: f.pixel_height,
        spotLengthSeconds: f.spot_length_seconds,
        loopLengthSeconds: f.loop_length_seconds,
        spotsPerLoop: f.spots_per_loop,
      })),
      rateCards: rateCards.map((rc) => ({
        id: rc.id,
        faceId: rc.face_id,
        currency: rc.currency,
        perDay: rc.rates?.perDay ?? null,
        perWeek: rc.rates?.perWeek ?? null,
        perMonth: rc.rates?.perMonth ?? null,
        minBookingDays: rc.min_booking_days,
        effectiveFrom: isoDate(rc.effective_from),
      })),
      recentBookings: recentBookings.map((b) => ({
        id: b.id,
        status: b.status,
        startDate: String(b.start_date).slice(0, 10),
        endDate: String(b.end_date).slice(0, 10),
        rate: b.rate !== null ? Number(b.rate) : null,
        currency: b.currency ?? defaultCurrencyForCountry(row.country),
        campaignName: b.campaign_name,
        agencyOrgName: b.agency_org_name,
      })),
      recentAuditLogs,
    };
  }

  private mapBillboardListRow(r: {
    id: string;
    code: string;
    name: string;
    type: string;
    format: string;
    sub_format: string | null;
    city: string | null;
    region: string | null;
    country: string;
    address: string | null;
    latitude: number;
    longitude: number;
    width: number | null;
    height: number | null;
    area: number | null;
    units: string | null;
    illumination_type: string;
    illumination_hours: string | null;
    permit_ref: string | null;
    status: string;
    rejection_reason: string | null;
    organization_id: string;
    partner_org_name: string;
    face_count: string;
    bookable_face_count: string;
    active_booking_count: string;
    confirmed_booking_count: string;
    pop_count: string;
    open_issue_count: string;
    sample_rate_monthly: number | null;
    sample_currency: string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }): AdminBillboardListItem {
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      type: r.type,
      format: r.format,
      subFormat: r.sub_format,
      city: r.city ?? 'Unknown',
      region: r.region,
      country: r.country,
      address: r.address,
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      width: r.width !== null ? Number(r.width) : null,
      height: r.height !== null ? Number(r.height) : null,
      area: r.area !== null ? Number(r.area) : null,
      units: r.units,
      illuminationType: r.illumination_type,
      illuminationHours: r.illumination_hours,
      permitRef: r.permit_ref,
      status: r.status,
      rejectionReason: r.rejection_reason,
      organizationId: r.organization_id,
      partnerOrgName: r.partner_org_name,
      faceCount: Number(r.face_count),
      bookableFaceCount: Number(r.bookable_face_count),
      activeBookingCount: Number(r.active_booking_count),
      confirmedBookingCount: Number(r.confirmed_booking_count),
      popCount: Number(r.pop_count),
      openIssueCount: Number(r.open_issue_count),
      sampleRateMonthly: r.sample_rate_monthly !== null ? Number(r.sample_rate_monthly) : null,
      sampleCurrency: r.sample_currency ?? defaultCurrencyForCountry(r.country),
      createdAt: isoDate(r.created_at),
      updatedAt: isoDate(r.updated_at),
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Organizations Directory & Lifecycle Controls (/admin/governance)
  // ---------------------------------------------------------------------------

  async listOrganizations(actor: PlatformAdminActor): Promise<PlatformOrganizationItem[]> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, Capability.ORG_MANAGE);
      const rows = await manager.query<
        Array<{
          id: string;
          name: string;
          type: string;
          country: string | null;
          default_currency: string | null;
          status: string;
          live_voice_enabled: boolean;
          live_voice_max_session_minutes: number;
          member_count: string;
          site_count: string;
          listed_site_count: string;
          campaign_count: string;
          created_at: Date | string;
        }>
      >(`
        SELECT
          o.id, o.name, o.type, o.country, o.default_currency, o.status,
          o.live_voice_enabled, o.live_voice_max_session_minutes, o.created_at,
          (SELECT COUNT(*) FROM memberships m WHERE m.organization_id::text = o.id::text AND m.status = 'active')::text AS member_count,
          (SELECT COUNT(*) FROM billboard_sites s WHERE s.organization_id::text = o.id::text AND s.demo_agency_id IS NULL AND s.research_agency_id IS NULL)::text AS site_count,
          (SELECT COUNT(*) FROM billboard_sites s WHERE s.organization_id::text = o.id::text AND s.status = 'listed' AND s.demo_agency_id IS NULL AND s.research_agency_id IS NULL)::text AS listed_site_count,
          (SELECT COUNT(*) FROM campaigns c WHERE c.organization_id::text = o.id::text OR c.client_org_id::text = o.id::text)::text AS campaign_count
        FROM organizations o
        ORDER BY
          CASE o.type WHEN 'platform' THEN 3 WHEN 'media_partner' THEN 0 WHEN 'agency' THEN 1 ELSE 2 END ASC,
          o.name ASC
      `);
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        type: r.type,
        country: r.country,
        defaultCurrency: r.default_currency,
        status: r.status,
        liveVoiceEnabled: Boolean(r.live_voice_enabled),
        liveVoiceMaxSessionMinutes: Number(r.live_voice_max_session_minutes ?? 15),
        memberCount: Number(r.member_count),
        siteCount: Number(r.site_count),
        listedSiteCount: Number(r.listed_site_count),
        campaignCount: Number(r.campaign_count),
        createdAt: isoDate(r.created_at),
      }));
    });
  }

  async updateOrganizationAiVoice(
    actor: PlatformAdminActor,
    orgId: string,
    dto: UpdateOrganizationAiVoiceDto,
  ): Promise<{ id: string; liveVoiceEnabled: boolean; liveVoiceMaxSessionMinutes: number }> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, Capability.ORG_MANAGE);
      const repo = manager.getRepository(OrganizationEntity);
      const org = await repo.findOne({ where: { id: orgId } });
      if (!org) throw new NotFoundException('Organization not found.');
      const minutes = Math.min(60, Math.max(1, Math.round(dto.liveVoiceMaxSessionMinutes)));
      const prev = {
        liveVoiceEnabled: Boolean(org.liveVoiceEnabled),
        liveVoiceMaxSessionMinutes: Number(org.liveVoiceMaxSessionMinutes ?? 15),
      };
      org.liveVoiceEnabled = Boolean(dto.liveVoiceEnabled);
      org.liveVoiceMaxSessionMinutes = minutes;
      await repo.save(org);
      await this.writeAudit(
        manager,
        actor,
        'org.ai_voice_updated',
        'organization',
        org.id,
        prev,
        {
          liveVoiceEnabled: org.liveVoiceEnabled,
          liveVoiceMaxSessionMinutes: org.liveVoiceMaxSessionMinutes,
          reason: dto.reason?.trim() || null,
          name: org.name,
        },
      );
      return {
        id: org.id,
        liveVoiceEnabled: org.liveVoiceEnabled,
        liveVoiceMaxSessionMinutes: org.liveVoiceMaxSessionMinutes,
      };
    });
  }

  async getAiUsageSummary(
    actor: PlatformAdminActor,
    days = 30,
  ): Promise<PlatformAiUsageSummaryResponse> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, Capability.AUDIT_VIEW);
      if (!this.aiUsage) {
        return {
          windowDays: days,
          generatedAt: new Date().toISOString(),
          totals: {
            eventCount: 0,
            voiceSessionCount: 0,
            inputTextTokens: 0,
            cachedInputTextTokens: 0,
            outputTextTokens: 0,
            inputAudioTokens: 0,
            cachedInputAudioTokens: 0,
            outputAudioTokens: 0,
            totalTokens: 0,
            estimatedCostUsd: 0,
          },
          byFeature: [],
          byOrganization: [],
          recentEvents: [],
        };
      }
      return this.aiUsage.getPlatformSummary(manager, days);
    });
  }

  async updateOrganizationStatus(
    actor: PlatformAdminActor,
    orgId: string,
    dto: UpdateOrganizationStatusDto,
  ): Promise<{ id: string; status: string }> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, Capability.ORG_MANAGE);
      const repo = manager.getRepository(OrganizationEntity);
      const org = await repo.findOne({ where: { id: orgId } });
      if (!org) throw new NotFoundException('Organization not found.');
      if (org.type === 'platform' && dto.status === 'suspended') {
        throw new BadRequestException('The OMG WeCA platform organization cannot be suspended.');
      }
      const prevStatus = org.status;
      org.status = dto.status;
      await repo.save(org);
      await this.writeAudit(
        manager,
        actor,
        'org.status_updated',
        'organization',
        org.id,
        { status: prevStatus },
        { status: dto.status, reason: dto.reason?.trim() || null, name: org.name },
      );
      return { id: org.id, status: org.status };
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Append-Only Audit Log Explorer (/admin/governance)
  // ---------------------------------------------------------------------------

  async listAuditLogs(
    actor: PlatformAdminActor,
    query: AdminAuditLogsQueryDto,
  ): Promise<PlatformAuditLogListResponse> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, Capability.AUDIT_VIEW);
      const page = query.page ?? 1;
      const limit = query.limit ?? 30;
      const offset = (page - 1) * limit;

      const conditions: string[] = [];
      const params: unknown[] = [];

      if (query.action && query.action !== 'all') {
        params.push(query.action);
        conditions.push(`a.action = $${params.length}`);
      }
      if (query.entityType && query.entityType !== 'all') {
        params.push(query.entityType);
        conditions.push(`a.entity_type = $${params.length}`);
      }
      if (query.organizationId) {
        params.push(query.organizationId);
        conditions.push(`a.actor_org_id::text = $${params.length}::text`);
      }
      if (query.search && query.search.trim().length > 0) {
        params.push(`%${query.search.trim()}%`);
        const idx = params.length;
        conditions.push(
          `(a.action ILIKE $${idx} OR a.entity_type ILIKE $${idx} OR COALESCE(a.entity_id, '') ILIKE $${idx} OR COALESCE(u.name, '') ILIKE $${idx} OR COALESCE(u.email, '') ILIKE $${idx} OR COALESCE(o.name, '') ILIKE $${idx})`,
        );
      }

      const whereSql = conditions.join(' AND ');
      const [countRow] = await manager.query<Array<{ total: string }>>(
        `
        SELECT COUNT(*)::text AS total
        FROM audit_logs a
        LEFT JOIN users u ON u.id::text = a.actor_user_id::text
        LEFT JOIN organizations o ON o.id::text = a.actor_org_id::text
        ${whereSql ? `WHERE ${whereSql}` : ''}
        `,
        params,
      );

      const actionRows = await manager.query<Array<{ action: string }>>(`
        SELECT DISTINCT action FROM audit_logs ORDER BY action ASC LIMIT 60
      `);

      const items = await this.fetchAuditLogItems(manager, whereSql, params, limit, offset);
      return {
        total: Number(countRow?.total ?? 0),
        page,
        limit,
        availableActions: actionRows.map((r) => r.action),
        items,
      };
    });
  }

  async exportAuditLogsCsv(
    actor: PlatformAdminActor,
    query: AdminAuditLogsQueryDto,
  ): Promise<Buffer> {
    const data = await this.listAuditLogs(actor, { ...query, page: 1, limit: 100 });
    return buildCsvBuffer(
      ['Timestamp (UTC)', 'Action', 'Entity Type', 'Entity ID', 'Actor', 'Organization', 'Before', 'After'],
      data.items.map((a) => [
        a.createdAt,
        a.action,
        a.entityType,
        a.entityId ?? '',
        a.actorEmail ?? a.actorName ?? '',
        a.actorOrgName ?? '',
        a.before ? JSON.stringify(a.before) : '',
        a.after ? JSON.stringify(a.after) : '',
      ]),
    );
  }

  private async fetchAuditLogItems(
    manager: EntityManager,
    whereSql: string,
    params: unknown[],
    limit: number,
    offset: number,
  ): Promise<PlatformAuditLogItem[]> {
    const p = [...params, limit, offset];
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;
    const rows = await manager.query<
      Array<{
        id: string;
        actor_user_id: string | null;
        actor_name: string | null;
        actor_email: string | null;
        actor_org_id: string | null;
        actor_org_name: string | null;
        action: string;
        entity_type: string;
        entity_id: string | null;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
        ip: string | null;
        created_at: Date | string;
      }>
    >(
      `
      SELECT
        a.id, a.actor_user_id, u.name AS actor_name, u.email AS actor_email,
        a.actor_org_id, o.name AS actor_org_name,
        a.action, a.entity_type, a.entity_id, a.before, a.after, a.ip, a.created_at
      FROM audit_logs a
      LEFT JOIN users u ON u.id::text = a.actor_user_id::text
      LEFT JOIN organizations o ON o.id::text = a.actor_org_id::text
      ${whereSql ? `WHERE ${whereSql}` : ''}
      ORDER BY a.created_at DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
      `,
      p,
    );
    return rows.map((r) => ({
      id: r.id,
      actorUserId: r.actor_user_id,
      actorName: r.actor_name,
      actorEmail: r.actor_email,
      actorOrgId: r.actor_org_id,
      actorOrgName: r.actor_org_name,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      before: r.before,
      after: r.after,
      ip: r.ip,
      createdAt: isoDate(r.created_at),
    }));
  }

  // ---------------------------------------------------------------------------
  // 5. WeCA Markets & Live FX Reference Rates (/admin/governance)
  // ---------------------------------------------------------------------------

  async getMarketsAndFx(actor: PlatformAdminActor): Promise<PlatformMarketsAndFxResponse> {
    const [markets, fxSnapshot] = await Promise.all([
      this.db.transaction(async (manager) => {
        await this.authorize(manager, actor, Capability.REFERENCE_DATA_MANAGE);
        const rows = await manager.query<
          Array<{
            id: string;
            name: string;
            country: string;
            site_count: string;
            listed_site_count: string;
            created_at: Date | string;
          }>
        >(`
          SELECT
            m.id, m.name, m.country, m.created_at,
            (SELECT COUNT(*) FROM billboard_sites s WHERE s.market_id::text = m.id::text AND s.demo_agency_id IS NULL AND s.research_agency_id IS NULL)::text AS site_count,
            (SELECT COUNT(*) FROM billboard_sites s WHERE s.market_id::text = m.id::text AND s.status = 'listed' AND s.demo_agency_id IS NULL AND s.research_agency_id IS NULL)::text AS listed_site_count
          FROM markets m
          ORDER BY m.country ASC, m.name ASC
        `);
        return rows.map((r) => ({
          id: r.id,
          name: r.name,
          country: r.country,
          siteCount: Number(r.site_count),
          listedSiteCount: Number(r.listed_site_count),
          createdAt: isoDate(r.created_at),
        }));
      }),
      this.fx.getSnapshotOrFallback(),
    ]);
    return {
      markets,
      fxSnapshot: {
        source: fxSnapshot.source,
        asOf: fxSnapshot.asOf,
        indicative: Boolean(fxSnapshot.indicative),
        rates: fxSnapshot.rates,
      },
    };
  }

  async createMarket(
    actor: PlatformAdminActor,
    dto: CreateAdminMarketDto,
  ): Promise<{ id: string; name: string; country: string; createdAt: string }> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, Capability.REFERENCE_DATA_MANAGE);
      const repo = manager.getRepository(MarketEntity);
      const saved = await repo.save(
        repo.create({
          name: dto.name.trim(),
          country: dto.country.trim(),
        }),
      );
      await this.writeAudit(manager, actor, 'market.created', 'market', saved.id, null, {
        name: saved.name,
        country: saved.country,
      });
      return {
        id: saved.id,
        name: saved.name,
        country: saved.country,
        createdAt: isoDate(saved.createdAt),
      };
    });
  }

  // ---------------------------------------------------------------- negotiated rates (SPEC §5.6)

  async listNegotiatedRates(actor: PlatformAdminActor): Promise<PlatformNegotiatedRatesResponse> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor);

      const [negCards, rackCards, siteRows, orgRows] = await Promise.all([
        manager.getRepository(RateCardEntity).find({
          where: { rateTier: 'agency_negotiated' },
          order: { createdAt: 'DESC' },
        }),
        manager.getRepository(RateCardEntity).find({
          where: { rateTier: 'rack' },
          order: { createdAt: 'DESC' },
        }),
        manager.query<
          Array<{
            id: string;
            name: string;
            code: string | null;
            city: string;
            country: string;
            format: string;
            status: string;
            organizationId: string;
          }>
        >(
          `SELECT id::text AS id, name, code, city, country, format, status, organization_id::text AS "organizationId"
             FROM billboard_sites
            WHERE demo_agency_id IS NULL
              AND research_agency_id IS NULL
              AND status <> 'decommissioned'
            ORDER BY city ASC, name ASC`,
        ),
        manager.query<
          Array<{
            id: string;
            name: string;
            type: string;
            country: string | null;
            defaultCurrency: string;
            status: string;
          }>
        >(
          `SELECT id::text AS id, name, type, country, default_currency AS "defaultCurrency", status
             FROM organizations
            ORDER BY name ASC`,
        ),
      ]);

      const siteMap = new Map(siteRows.map((s) => [s.id, s]));
      const orgMap = new Map(orgRows.map((o) => [o.id, o]));
      const rackBySite = new Map<string, RateCardEntity>();
      for (const r of rackCards) {
        if (r.siteId && !rackBySite.has(r.siteId)) {
          rackBySite.set(r.siteId, r);
        }
      }

      const statusRank = (s: string) =>
        s === 'pending_partner_acceptance' ? 0 : s === 'accepted' ? 1 : s === 'declined' ? 2 : 3;

      const proposals: PlatformNegotiatedRateItem[] = negCards
        .map((c) => {
          const site = c.siteId ? siteMap.get(c.siteId) : undefined;
          const rack = c.siteId ? rackBySite.get(c.siteId) : undefined;
          const partner = orgMap.get(c.organizationId);
          const targets =
            Array.isArray(c.targetOrgIds) && c.targetOrgIds.length
              ? c.targetOrgIds
              : c.agencyOrgId
                ? [c.agencyOrgId]
                : [];
          const targetOrgs = targets
            .map((id) => orgMap.get(id))
            .filter((o): o is NonNullable<typeof o> => Boolean(o))
            .map((o) => ({ id: o.id, name: o.name, type: o.type, country: o.country }));
          const rackDay = rack?.rates?.perDay;
          const negDay = c.rates?.perDay;
          const discountPct =
            typeof rackDay === 'number' &&
            rackDay > 0 &&
            typeof negDay === 'number' &&
            negDay < rackDay
              ? Math.round(((rackDay - negDay) / rackDay) * 1000) / 10
              : null;
          return {
            id: c.id,
            siteId: c.siteId ?? '',
            siteName: site?.name ?? 'Unknown site',
            siteCode: site?.code ?? null,
            city: site?.city ?? '',
            country: site?.country ?? '',
            format: site?.format ?? '',
            faceId: c.faceId ?? null,
            partnerOrgId: c.organizationId,
            partnerOrgName: partner?.name ?? 'Media Partner',
            currency: c.currency,
            rates: c.rates,
            rackRates: rack?.rates ?? null,
            discountPct,
            targetOrgIds: targets,
            targetOrgs,
            negotiationStatus: c.negotiationStatus,
            notes: c.notes ?? null,
            effectiveFrom: isoDate(c.effectiveFrom),
            effectiveTo: isoDateOrNull(c.effectiveTo),
            acceptedAt: isoDateOrNull(c.acceptedAt),
            declinedAt: isoDateOrNull(c.declinedAt),
            declineReason: c.declineReason ?? null,
            createdAt: isoDate(c.createdAt),
          };
        })
        .sort((a, b) => statusRank(a.negotiationStatus) - statusRank(b.negotiationStatus));

      const eligibleSites: PlatformNegotiatedRateEligibleSite[] = [];
      for (const s of siteRows) {
        const rack = rackBySite.get(s.id);
        if (!rack) continue;
        eligibleSites.push({
          siteId: s.id,
          siteName: s.name,
          siteCode: s.code,
          city: s.city,
          country: s.country,
          format: s.format,
          status: s.status,
          partnerOrgId: s.organizationId,
          partnerOrgName: orgMap.get(s.organizationId)?.name ?? 'Media Partner',
          currency: rack.currency,
          rackRates: rack.rates,
        });
      }

      const targetableOrgs = orgRows
        .filter((o) => o.status === 'active' && (o.type === 'agency' || o.type === 'brand'))
        .map((o) => ({
          id: o.id,
          name: o.name,
          type: o.type as 'agency' | 'brand',
          country: o.country,
          defaultCurrency: o.defaultCurrency,
        }));

      return {
        summary: {
          total: proposals.length,
          pendingPartnerAcceptance: proposals.filter(
            (p) => p.negotiationStatus === 'pending_partner_acceptance',
          ).length,
          accepted: proposals.filter((p) => p.negotiationStatus === 'accepted').length,
          declined: proposals.filter((p) => p.negotiationStatus === 'declined').length,
          revoked: proposals.filter((p) => p.negotiationStatus === 'revoked').length,
        },
        proposals,
        eligibleSites,
        targetableOrgs,
      };
    });
  }

  async proposeNegotiatedRate(
    actor: PlatformAdminActor,
    dto: CreateNegotiatedRateDto,
  ): Promise<PlatformNegotiatedRateItem> {
    const created = await this.db.transaction(async (manager) => {
      await this.authorize(manager, actor);

      const siteRows = await manager.query<
        Array<{
          id: string;
          name: string;
          code: string | null;
          city: string;
          country: string;
          format: string;
          organizationId: string;
          demoAgencyId: string | null;
          researchAgencyId: string | null;
        }>
      >(
        `SELECT id::text AS id, name, code, city, country, format,
                organization_id::text AS "organizationId",
                demo_agency_id::text AS "demoAgencyId",
                research_agency_id::text AS "researchAgencyId"
           FROM billboard_sites
          WHERE id = $1::uuid
          LIMIT 1`,
        [dto.siteId],
      );
      const site = siteRows[0];
      if (!site) throw new NotFoundException('Selected billboard site was not found.');
      if (site.demoAgencyId || site.researchAgencyId) {
        throw new BadRequestException('Demo or research reference sites cannot have negotiated rates.');
      }

      const rackCards = await manager.getRepository(RateCardEntity).find({
        where: { siteId: site.id, rateTier: 'rack' },
        order: { createdAt: 'DESC' },
      });
      const activeRack = rackCards[0];
      if (!activeRack) {
        throw new BadRequestException(
          'This site does not have an active Rack Rate yet. The media partner must enter their Rack Rate first.',
        );
      }

      const uniqueTargets = [...new Set(dto.targetOrgIds)];
      const targetOrgRows = await manager.query<
        Array<{ id: string; name: string; type: string; country: string | null }>
      >(
        `SELECT id::text AS id, name, type, country
           FROM organizations
          WHERE id::text = ANY($1::text[])
            AND status = 'active'
            AND type IN ('agency', 'brand')`,
        [uniqueTargets],
      );
      if (targetOrgRows.length !== uniqueTargets.length) {
        throw new BadRequestException(
          'All selected target organizations must be active Agency or Brand Client accounts.',
        );
      }

      let resolvedRates: { perDay?: number; perWeek?: number; perMonth?: number } = {};
      const hasExplicitRates = Boolean(
        dto.rates &&
          ((dto.rates.perDay && dto.rates.perDay > 0) ||
            (dto.rates.perWeek && dto.rates.perWeek > 0) ||
            (dto.rates.perMonth && dto.rates.perMonth > 0)),
      );
      if (hasExplicitRates && dto.rates) {
        resolvedRates = {
          ...(dto.rates.perDay ? { perDay: Math.round(dto.rates.perDay * 100) / 100 } : {}),
          ...(dto.rates.perWeek ? { perWeek: Math.round(dto.rates.perWeek * 100) / 100 } : {}),
          ...(dto.rates.perMonth ? { perMonth: Math.round(dto.rates.perMonth * 100) / 100 } : {}),
        };
      } else if (typeof dto.discountPct === 'number' && dto.discountPct > 0) {
        const factor = 1 - dto.discountPct / 100;
        resolvedRates = {
          ...(activeRack.rates.perDay
            ? { perDay: Math.max(1, Math.round(activeRack.rates.perDay * factor)) }
            : {}),
          ...(activeRack.rates.perWeek
            ? { perWeek: Math.max(1, Math.round(activeRack.rates.perWeek * factor)) }
            : {}),
          ...(activeRack.rates.perMonth
            ? { perMonth: Math.max(1, Math.round(activeRack.rates.perMonth * factor)) }
            : {}),
        };
      } else {
        throw new BadRequestException(
          'Provide either a discount percentage off Rack Rate or explicit negotiated rate amounts.',
        );
      }

      const firstAgency = targetOrgRows.find((o) => o.type === 'agency');
      const effectiveFrom = dto.effectiveFrom ? new Date(dto.effectiveFrom) : new Date();
      const effectiveTo = dto.effectiveTo ? new Date(dto.effectiveTo) : undefined;
      if (effectiveTo && effectiveTo < effectiveFrom) {
        throw new BadRequestException('Effective end date must be on or after the start date.');
      }

      const repo = manager.getRepository(RateCardEntity);
      const saved = await repo.save(
        repo.create({
          organizationId: site.organizationId,
          siteId: site.id,
          faceId: dto.faceId ?? undefined,
          agencyOrgId: firstAgency?.id ?? uniqueTargets[0],
          targetOrgIds: uniqueTargets,
          rateTier: 'agency_negotiated',
          negotiationStatus: 'pending_partner_acceptance',
          proposedByUserId: actor.userId,
          proposedByOrgId: actor.organizationId,
          acceptedAt: null,
          acceptedByUserId: null,
          declinedAt: null,
          declineReason: null,
          notes: dto.notes?.trim() || null,
          currency: dto.currency || activeRack.currency,
          rates: resolvedRates,
          minBookingDays: activeRack.minBookingDays ?? null,
          seasonalRules: null,
          effectiveFrom,
          effectiveTo,
        }),
      );

      await this.writeAudit(manager, actor, 'negotiated_rate.proposed', 'rate_card', saved.id, null, {
        siteId: site.id,
        siteName: site.name,
        partnerOrgId: site.organizationId,
        targetOrgIds: uniqueTargets,
        currency: saved.currency,
        rates: saved.rates,
        negotiationStatus: saved.negotiationStatus,
      });

      const partnerRows = await manager.query<Array<{ name: string }>>(
        `SELECT name FROM organizations WHERE id = $1::uuid LIMIT 1`,
        [site.organizationId],
      );
      const rackDay = activeRack.rates.perDay;
      const negDay = saved.rates.perDay;
      const discountPct =
        typeof rackDay === 'number' && rackDay > 0 && typeof negDay === 'number' && negDay < rackDay
          ? Math.round(((rackDay - negDay) / rackDay) * 1000) / 10
          : dto.discountPct ?? null;

      return {
        item: {
          id: saved.id,
          siteId: site.id,
          siteName: site.name,
          siteCode: site.code,
          city: site.city,
          country: site.country,
          format: site.format,
          faceId: saved.faceId ?? null,
          partnerOrgId: site.organizationId,
          partnerOrgName: partnerRows[0]?.name ?? 'Media Partner',
          currency: saved.currency,
          rates: saved.rates,
          rackRates: activeRack.rates,
          discountPct,
          targetOrgIds: uniqueTargets,
          targetOrgs: targetOrgRows.map((o) => ({
            id: o.id,
            name: o.name,
            type: o.type,
            country: o.country,
          })),
          negotiationStatus: saved.negotiationStatus,
          notes: saved.notes ?? null,
          effectiveFrom: isoDate(saved.effectiveFrom),
          effectiveTo: isoDateOrNull(saved.effectiveTo),
          acceptedAt: null,
          declinedAt: null,
          declineReason: null,
          createdAt: isoDate(saved.createdAt),
        } satisfies PlatformNegotiatedRateItem,
      };
    });

    // Notify the media partner org so they can one-click accept
    if (this.notifications) {
      const targetNames = created.item.targetOrgs.map((o) => o.name).join(', ');
      const pctLabel =
        created.item.discountPct != null ? ` (-${created.item.discountPct}% off rack)` : '';
      await this.notifications
        .dispatchToOrganization({
          organizationId: created.item.partnerOrgId,
          category: 'booking',
          eventType: 'negotiated_rate_proposed',
          severity: 'info',
          title: {
            en: `New negotiated rate proposal · ${created.item.siteName}`,
            fr: `Nouvelle proposition de tarif négocié · ${created.item.siteName}`,
          },
          body: {
            en: `OMG WeCA proposed ${created.item.currency} ${created.item.rates.perDay ?? ''}/day${pctLabel} for ${targetNames} on ${created.item.siteName}. Review and one-click accept to activate.`,
            fr: `OMG WeCA propose ${created.item.currency} ${created.item.rates.perDay ?? ''}/jour${pctLabel} pour ${targetNames} sur ${created.item.siteName}. Consultez et acceptez en un clic pour l'activer.`,
          },
          deepLink: `/sites/detail?id=${created.item.siteId}`,
          entityType: 'rate_card',
          entityId: created.item.id,
          emailActionLabel: {
            en: 'Review & Accept Rate',
            fr: 'Examiner et accepter le tarif',
          },
        })
        .catch(() => undefined);
    }

    return created.item;
  }

  async revokeNegotiatedRate(
    actor: PlatformAdminActor,
    rateCardId: string,
    dto: RevokeNegotiatedRateDto,
  ): Promise<{ id: string; negotiationStatus: 'revoked' }> {
    const result = await this.db.transaction(async (manager) => {
      await this.authorize(manager, actor);
      const repo = manager.getRepository(RateCardEntity);
      const rc = await repo.findOne({ where: { id: rateCardId } });
      if (!rc || rc.rateTier !== 'agency_negotiated') {
        throw new NotFoundException('Negotiated rate card not found.');
      }
      const before = { negotiationStatus: rc.negotiationStatus, notes: rc.notes };
      rc.negotiationStatus = 'revoked';
      if (dto.reason?.trim()) {
        rc.declineReason = dto.reason.trim();
      }
      await repo.save(rc);
      await this.writeAudit(manager, actor, 'negotiated_rate.revoked', 'rate_card', rc.id, before, {
        negotiationStatus: 'revoked',
        reason: dto.reason?.trim() || null,
      });
      return { id: rc.id, negotiationStatus: 'revoked' as const };
    });
    return result;
  }
}
