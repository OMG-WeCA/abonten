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
  IssueCommentSummary,
  IssueLifecycleStatus,
  IssueSeverity,
  MonitoringCampaignSummary,
  MonitoringFaceCard,
  MonitoringIssueSummary,
  MonitoringOverviewResponse,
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
import { IssueCommentEntity } from '../common/entities/issue-comment.entity';
import { IssueEntity } from '../common/entities/issue.entity';
import { OrganizationEntity } from '../common/entities/organization.entity';
import { PopService } from '../pop/pop.service';
import { NotificationsService } from '../notifications/notifications.service';
import type {
  AddIssueCommentDto,
  CreateIssueDto,
  UpdateIssueStatusDto,
} from './dto/monitoring.dto';

export interface MonitoringActor {
  userId: string;
  organizationId: string;
  ip?: string;
}

interface AuthorizedMonitoringActor {
  userId: string;
  userName: string;
  organizationId: string;
  orgType: 'brand' | 'agency' | 'media_partner' | 'platform';
  orgName: string;
  caps: Set<Capability>;
}

const VALID_TRANSITIONS: Record<IssueLifecycleStatus, IssueLifecycleStatus[]> = {
  open: ['acknowledged', 'in_progress', 'resolved'],
  acknowledged: ['in_progress', 'resolved'],
  in_progress: ['resolved', 'acknowledged'],
  resolved: ['closed', 'in_progress'],
  closed: ['in_progress'],
};

@Injectable()
export class MonitoringService {
  constructor(
    private readonly db: DatabaseService,
    private readonly capabilities: CapabilityResolverService,
    private readonly popService: PopService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private async authorize(
    manager: EntityManager,
    actor: MonitoringActor,
    allowedOrgTypes: Array<'brand' | 'agency' | 'media_partner' | 'platform'>,
  ): Promise<AuthorizedMonitoringActor> {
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
    if (!allowedOrgTypes.includes(org.type as AuthorizedMonitoringActor['orgType'])) {
      throw new ForbiddenException('Workspace type not permitted for monitoring.');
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
      orgType: org.type as AuthorizedMonitoringActor['orgType'],
      orgName: org.name,
      caps,
    };
  }

  private async writeAudit(
    manager: EntityManager,
    actor: MonitoringActor,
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

  private canViewMonitoring(auth: AuthorizedMonitoringActor): boolean {
    if (auth.orgType === 'brand') {
      return (
        auth.caps.has(Capability.MONITORING_VIEW) ||
        auth.caps.has(Capability.CAMPAIGN_VIEW) ||
        auth.caps.has(Capability.POP_VIEW)
      );
    }
    if (auth.orgType === 'agency') {
      return auth.caps.has(Capability.MONITORING_VIEW) || auth.caps.has(Capability.CAMPAIGN_VIEW);
    }
    if (auth.orgType === 'media_partner') {
      return (
        auth.caps.has(Capability.POP_VIEW) ||
        auth.caps.has(Capability.POP_CAPTURE) ||
        auth.caps.has(Capability.BOOKING_VIEW)
      );
    }
    return auth.caps.has(Capability.PLATFORM_ADMIN);
  }

  private async loadIssues(
    manager: EntityManager,
    whereClause: string,
    params: unknown[],
    proofMap: Map<string, PopRecordSummary>,
  ): Promise<MonitoringIssueSummary[]> {
    const rows = await manager.query<
      Array<{
        id: string;
        campaignId: string | null;
        campaignName: string | null;
        bookingId: string | null;
        popId: string | null;
        faceId: string | null;
        faceLabel: string | null;
        siteCode: string | null;
        siteName: string | null;
        city: string | null;
        type: string;
        severity: string | null;
        status: string;
        ownerOrgId: string | null;
        ownerOrgName: string | null;
        summary: string | null;
        dueAt: Date | string | null;
        resolvedAt: Date | string | null;
        createdAt: Date | string;
        updatedAt: Date | string;
      }>
    >(
      `SELECT
        i.id::text AS id,
        i.campaign_id AS "campaignId",
        c.name AS "campaignName",
        i.booking_id AS "bookingId",
        i.pop_id AS "popId",
        b.face_id AS "faceId",
        f.face_label AS "faceLabel",
        s.code AS "siteCode",
        s.name AS "siteName",
        s.city AS city,
        i.type AS type,
        i.severity AS severity,
        i.status AS status,
        i.owner_org_id AS "ownerOrgId",
        owner.name AS "ownerOrgName",
        i.summary AS summary,
        i.due_at AS "dueAt",
        i.resolved_at AS "resolvedAt",
        i.created_at AS "createdAt",
        i.updated_at AS "updatedAt"
      FROM issues i
      LEFT JOIN campaigns c ON c.id::text = i.campaign_id
      LEFT JOIN bookings b ON b.id::text = i.booking_id
      LEFT JOIN site_faces f ON f.id::text = b.face_id
      LEFT JOIN billboard_sites s ON s.id::text = f.site_id
      LEFT JOIN organizations owner ON owner.id::text = i.owner_org_id
      WHERE ${whereClause}
      ORDER BY
        CASE WHEN i.status IN ('resolved', 'closed') THEN 1 ELSE 0 END ASC,
        CASE i.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
        i.created_at DESC`,
      params,
    );
    if (!rows.length) return [];

    const issueIds = rows.map((r) => r.id);
    const commentRows = await manager.query<
      Array<{
        id: string;
        issueId: string;
        authorUserId: string;
        authorName: string;
        authorOrgName: string | null;
        body: string;
        createdAt: Date | string;
      }>
    >(
      `SELECT
        ic.id::text AS id,
        ic.issue_id AS "issueId",
        ic.author_user_id AS "authorUserId",
        COALESCE(u.name, 'Team Member') AS "authorName",
        (
          SELECT o.name FROM memberships m
          JOIN organizations o ON o.id::text = m.organization_id
          WHERE m.user_id = ic.author_user_id AND m.status = 'active'
          ORDER BY m.created_at ASC
          LIMIT 1
        ) AS "authorOrgName",
        ic.body AS body,
        ic.created_at AS "createdAt"
      FROM issue_comments ic
      LEFT JOIN users u ON u.id::text = ic.author_user_id
      WHERE ic.issue_id = ANY($1::text[])
      ORDER BY ic.created_at ASC`,
      [issueIds],
    );

    const commentsByIssue = new Map<string, IssueCommentSummary[]>();
    for (const cm of commentRows) {
      const list = commentsByIssue.get(cm.issueId) ?? [];
      list.push({
        id: cm.id,
        issueId: cm.issueId,
        authorUserId: cm.authorUserId,
        authorName: cm.authorName,
        authorOrgName: cm.authorOrgName,
        body: cm.body,
        createdAt: new Date(cm.createdAt).toISOString(),
      });
      commentsByIssue.set(cm.issueId, list);
    }

    return rows.map((row) => {
      const comments = commentsByIssue.get(row.id) ?? [];
      return {
        id: row.id,
        campaignId: row.campaignId,
        campaignName: row.campaignName,
        bookingId: row.bookingId,
        popId: row.popId,
        faceId: row.faceId,
        faceLabel: row.faceLabel,
        siteCode: row.siteCode,
        siteName: row.siteName,
        city: row.city,
        type: row.type,
        severity: (row.severity ?? 'medium') as IssueSeverity,
        status: row.status as IssueLifecycleStatus,
        ownerOrgId: row.ownerOrgId,
        ownerOrgName: row.ownerOrgName,
        summary: row.summary ?? row.type,
        dueAt: row.dueAt ? new Date(row.dueAt).toISOString() : null,
        resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
        commentCount: comments.length,
        comments,
        originatingPop: row.popId ? (proofMap.get(row.popId) ?? null) : null,
        createdAt: new Date(row.createdAt).toISOString(),
        updatedAt: new Date(row.updatedAt).toISOString(),
      };
    });
  }

  /**
   * Unified, strictly tenant-scoped Live Monitoring overview for:
   * - Brand Client (strictly campaigns where client_org_id = actor.organizationId)
   * - Agency (strictly campaigns where organization_id = actor.organizationId)
   * - Media Partner (strictly campaigns with bookings on partner-owned sites)
   */
  async getOverview(
    actor: MonitoringActor,
    requestedCampaignId?: string,
  ): Promise<MonitoringOverviewResponse> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor, [
        'brand',
        'agency',
        'media_partner',
        'platform',
      ]);
      if (!this.canViewMonitoring(auth)) {
        throw new ForbiddenException('Monitoring view access required.');
      }

      // Scope visible campaigns per organization type
      let campaignWhere: string;
      let campaignParams: unknown[];
      if (auth.orgType === 'brand') {
        campaignWhere = 'c.client_org_id = $1 AND c.scenario_of IS NULL';
        campaignParams = [actor.organizationId];
      } else if (auth.orgType === 'agency') {
        campaignWhere = 'c.organization_id = $1 AND c.scenario_of IS NULL';
        campaignParams = [actor.organizationId];
      } else if (auth.orgType === 'media_partner') {
        campaignWhere = `c.scenario_of IS NULL AND EXISTS (
          SELECT 1 FROM campaign_items ci
          JOIN bookings b ON b.campaign_item_id = ci.id::text
          JOIN site_faces f ON f.id::text = b.face_id
          JOIN billboard_sites s ON s.id::text = f.site_id
          WHERE ci.campaign_id = c.id::text AND s.organization_id = $1
        )`;
        campaignParams = [actor.organizationId];
      } else {
        campaignWhere = 'c.scenario_of IS NULL';
        campaignParams = [];
      }

      const rawCampaigns = await manager.query<
        Array<{
          id: string;
          name: string;
          agencyOrgName: string;
          clientOrgId: string | null;
          clientName: string | null;
          status: string;
          flightStart: Date | string | null;
          flightEnd: Date | string | null;
        }>
      >(
        `SELECT
          c.id::text AS id,
          c.name AS name,
          agency.name AS "agencyOrgName",
          c.client_org_id AS "clientOrgId",
          client.name AS "clientName",
          c.status AS status,
          c.flight_start AS "flightStart",
          c.flight_end AS "flightEnd"
        FROM campaigns c
        JOIN organizations agency ON agency.id::text = c.organization_id
        LEFT JOIN organizations client ON client.id::text = c.client_org_id AND client.type = 'brand'
        WHERE ${campaignWhere}
        ORDER BY c.updated_at DESC, c.created_at DESC`,
        campaignParams,
      );

      if (!rawCampaigns.length) {
        return {
          viewerOrgType: auth.orgType,
          campaigns: [],
          selectedCampaignId: null,
          faces: [],
          proofs: [],
          issues: [],
          summary: {
            totalActiveFaces: 0,
            verifiedFaces: 0,
            intactFaces: 0,
            openIssues: 0,
            latestProofAt: null,
          },
          asOf: new Date().toISOString(),
        };
      }

      const visibleCampaignIds = rawCampaigns.map((c) => c.id);
      const selectedCampaignId =
        requestedCampaignId && visibleCampaignIds.includes(requestedCampaignId)
          ? requestedCampaignId
          : rawCampaigns[0].id;

      // Load proofs for all visible campaigns (scoped for partner to owned sites only)
      const popWhere =
        auth.orgType === 'media_partner'
          ? 'c.id::text = ANY($1::text[]) AND s.organization_id = $2'
          : 'c.id::text = ANY($1::text[])';
      const popParams =
        auth.orgType === 'media_partner'
          ? [visibleCampaignIds, actor.organizationId]
          : [visibleCampaignIds];
      const allProofs = await this.popService.loadPopRecords(manager, popWhere, popParams);
      const proofMap = new Map(allProofs.map((p) => [p.id, p]));

      // Load bookings/faces for visible campaigns
      const bookingWhere =
        auth.orgType === 'media_partner'
          ? "ci.campaign_id = ANY($1::text[]) AND b.status <> 'cancelled' AND s.organization_id = $2"
          : "ci.campaign_id = ANY($1::text[]) AND b.status <> 'cancelled'";
      const bookingParams =
        auth.orgType === 'media_partner'
          ? [visibleCampaignIds, actor.organizationId]
          : [visibleCampaignIds];

      const allBookings = await manager.query<
        Array<{
          bookingId: string;
          campaignId: string;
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
          partnerOrgName: string;
          startDate: string;
          endDate: string;
          bookingStatus: string;
        }>
      >(
        `SELECT
          b.id::text AS "bookingId",
          ci.campaign_id AS "campaignId",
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
          partner.name AS "partnerOrgName",
          b.start_date::text AS "startDate",
          b.end_date::text AS "endDate",
          b.status AS "bookingStatus"
        FROM bookings b
        JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
        JOIN site_faces f ON f.id::text = b.face_id
        JOIN billboard_sites s ON s.id::text = f.site_id
        JOIN organizations partner ON partner.id::text = s.organization_id
        WHERE ${bookingWhere}
        ORDER BY b.start_date ASC, s.code ASC`,
        bookingParams,
      );

      // Load issues across visible campaigns (partner scoped to owned sites/ownerOrgId)
      const issueWhere =
        auth.orgType === 'media_partner'
          ? 'i.campaign_id = ANY($1::text[]) AND (i.owner_org_id = $2 OR s.organization_id = $2)'
          : 'i.campaign_id = ANY($1::text[])';
      const issueParams =
        auth.orgType === 'media_partner'
          ? [visibleCampaignIds, actor.organizationId]
          : [visibleCampaignIds];
      const allIssues = await this.loadIssues(manager, issueWhere, issueParams, proofMap);

      const quoteStatsRows = await manager.query<
        Array<{
          campaignId: string;
          currency: string | null;
          rackSubtotal: number;
          negotiatedSubtotal: number;
          negotiatedQuoteCount: number;
          totalQuoteCount: number;
        }>
      >(
        `SELECT q.campaign_id AS "campaignId",
                MAX(q.currency) AS currency,
                COALESCE(SUM(COALESCE(q.rack_subtotal, q.subtotal, 0)), 0)::float8 AS "rackSubtotal",
                COALESCE(SUM(COALESCE(q.subtotal, 0)), 0)::float8 AS "negotiatedSubtotal",
                COUNT(*) FILTER (WHERE q.rate_tier = 'agency_negotiated' OR COALESCE(q.negotiated_savings, 0) > 0)::int AS "negotiatedQuoteCount",
                COUNT(*)::int AS "totalQuoteCount"
           FROM quotes q
          WHERE q.campaign_id = ANY($1::text[])
            AND q.status <> 'void'
          GROUP BY q.campaign_id`,
        [visibleCampaignIds],
      );
      const commercialByCampaign = new Map(quoteStatsRows.map((r) => [r.campaignId, r]));

      // Build per-campaign rollup summaries
      const campaigns: MonitoringCampaignSummary[] = rawCampaigns.map((c) => {
        const cBookings = allBookings.filter((b) => b.campaignId === c.id);
        const cProofs = allProofs.filter((p) => p.campaignId === c.id);
        const cIssues = allIssues.filter(
          (i) => i.campaignId === c.id && !['resolved', 'closed'].includes(i.status),
        );
        const latestByBooking = new Map<string, PopRecordSummary>();
        for (const p of cProofs) {
          if (!latestByBooking.has(p.bookingId)) latestByBooking.set(p.bookingId, p);
        }
        const verifiedFaces = latestByBooking.size;
        const intactFaces = [...latestByBooking.values()].filter((p) => p.status === 'intact').length;
        const cv = commercialByCampaign.get(c.id);
        const rackSub = cv ? Number(cv.rackSubtotal ?? 0) : 0;
        const negSub = cv ? Number(cv.negotiatedSubtotal ?? 0) : 0;
        const agencySavings = Math.max(0, Math.round((rackSub - negSub) * 100) / 100);
        const savingsPct =
          rackSub > 0 && agencySavings > 0
            ? Math.round((agencySavings / rackSub) * 1000) / 10
            : 0;
        return {
          id: c.id,
          name: c.name,
          agencyOrgName: c.agencyOrgName,
          clientOrgId: c.clientOrgId,
          clientName: c.clientName,
          status: c.status,
          flightStart: c.flightStart ? new Date(c.flightStart).toISOString().slice(0, 10) : null,
          flightEnd: c.flightEnd ? new Date(c.flightEnd).toISOString().slice(0, 10) : null,
          totalFaces: cBookings.length,
          verifiedFaces,
          intactFaces,
          openIssueCount: cIssues.length,
          latestProofAt: cProofs[0]?.capturedAt ?? null,
          commercialValue:
            cv && cv.totalQuoteCount > 0
              ? {
                  currency: cv.currency ?? 'NGN',
                  rackSubtotal: rackSub,
                  negotiatedSubtotal: negSub,
                  agencySavings,
                  savingsPct,
                  negotiatedQuoteCount: Number(cv.negotiatedQuoteCount ?? 0),
                  totalQuoteCount: Number(cv.totalQuoteCount ?? 0),
                }
              : null,
        };
      });

      // Project selected campaign faces, proofs, issues
      const selectedProofs = allProofs.filter((p) => p.campaignId === selectedCampaignId);
      const selectedIssues = allIssues.filter((i) => i.campaignId === selectedCampaignId);
      const selectedBookings = allBookings.filter((b) => b.campaignId === selectedCampaignId);

      const faces: MonitoringFaceCard[] = selectedBookings.map((b) => {
        const bProofs = selectedProofs.filter((p) => p.bookingId === b.bookingId);
        const openIssueCount = selectedIssues.filter(
          (i) => i.bookingId === b.bookingId && !['resolved', 'closed'].includes(i.status),
        ).length;
        return {
          bookingId: b.bookingId,
          faceId: b.faceId,
          faceLabel: b.faceLabel,
          siteId: b.siteId,
          siteCode: b.siteCode,
          siteName: b.siteName,
          city: b.city,
          format: b.format,
          dimensions: `${b.width}×${b.height}${b.units}`,
          partnerOrgName: b.partnerOrgName,
          startDate: b.startDate,
          endDate: b.endDate,
          bookingStatus: b.bookingStatus,
          latestPop: bProofs[0] ?? null,
          popCount: bProofs.length,
          openIssueCount,
        };
      });

      const verifiedFaces = faces.filter((f) => f.latestPop !== null).length;
      const intactFaces = faces.filter((f) => f.latestPop?.status === 'intact').length;
      const openIssues = selectedIssues.filter(
        (i) => !['resolved', 'closed'].includes(i.status),
      ).length;

      return {
        viewerOrgType: auth.orgType,
        campaigns,
        selectedCampaignId,
        faces,
        proofs: selectedProofs,
        issues: selectedIssues,
        summary: {
          totalActiveFaces: faces.length,
          verifiedFaces,
          intactFaces,
          openIssues,
          latestProofAt: selectedProofs[0]?.capturedAt ?? null,
        },
        asOf: new Date().toISOString(),
      };
    });
  }

  /** Report a new issue (Client flag, Agency escalation, or Partner alert). */
  async createIssue(actor: MonitoringActor, dto: CreateIssueDto): Promise<MonitoringIssueSummary> {
    const tx = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor, [
        'brand',
        'agency',
        'media_partner',
        'platform',
      ]);
      const canCreate =
        auth.caps.has(Capability.ISSUE_CREATE) ||
        auth.caps.has(Capability.POP_CAPTURE) ||
        auth.caps.has(Capability.POP_MANAGE) ||
        auth.caps.has(Capability.PLATFORM_ADMIN);
      if (!canCreate) {
        throw new ForbiddenException('Issue-create capability required.');
      }

      const [camp] = await manager.query<
        Array<{ id: string; agencyOrgId: string; clientOrgId: string | null }>
      >(
        `SELECT id::text AS id, organization_id AS "agencyOrgId", client_org_id AS "clientOrgId"
         FROM campaigns WHERE id = $1::uuid`,
        [dto.campaignId],
      );
      if (!camp) throw new NotFoundException('Campaign not found.');

      let ownerOrgId: string | undefined;
      if (dto.bookingId) {
        const [bookingMeta] = await manager.query<
          Array<{ campaignId: string; partnerOrgId: string }>
        >(
          `SELECT ci.campaign_id AS "campaignId", s.organization_id AS "partnerOrgId"
           FROM bookings b
           JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
           JOIN site_faces f ON f.id::text = b.face_id
           JOIN billboard_sites s ON s.id::text = f.site_id
           WHERE b.id = $1::uuid`,
          [dto.bookingId],
        );
        if (!bookingMeta || bookingMeta.campaignId !== dto.campaignId) {
          throw new BadRequestException('Selected booking does not belong to this campaign.');
        }
        ownerOrgId = bookingMeta.partnerOrgId;
      }

      const tenantAllowed =
        (auth.orgType === 'brand' && camp.clientOrgId === actor.organizationId) ||
        (auth.orgType === 'agency' && camp.agencyOrgId === actor.organizationId) ||
        (auth.orgType === 'media_partner' && ownerOrgId === actor.organizationId) ||
        auth.orgType === 'platform';
      if (!tenantAllowed) {
        throw new ForbiddenException('You do not have access to report an issue on this campaign.');
      }

      const severity = dto.severity ?? 'medium';
      const slaHours = severity === 'critical' ? 6 : severity === 'high' ? 24 : 48;
      const dueAt = new Date(Date.now() + slaHours * 60 * 60 * 1000);

      const repo = manager.getRepository(IssueEntity);
      const created = await repo.save(
        repo.create({
          campaignId: dto.campaignId,
          bookingId: dto.bookingId ?? undefined,
          popId: dto.popId ?? undefined,
          type: dto.type,
          severity,
          status: 'open',
          ownerOrgId: ownerOrgId ?? camp.agencyOrgId,
          summary: dto.summary.trim(),
          dueAt,
        }),
      );

      await this.writeAudit(manager, actor, 'issue.created', 'issue', created.id, null, {
        campaignId: dto.campaignId,
        bookingId: dto.bookingId ?? null,
        popId: dto.popId ?? null,
        type: dto.type,
        severity,
        ownerOrgId: created.ownerOrgId ?? null,
      });

      const popRecords = dto.popId
        ? await this.popService.loadPopRecords(manager, 'p.id = $1::uuid', [dto.popId])
        : [];
      const [loaded] = await this.loadIssues(
        manager,
        'i.id = $1::uuid',
        [created.id],
        new Map(popRecords.map((p) => [p.id, p])),
      );
      return {
        loaded,
        notifyOrgs: Array.from(
          new Set(
            [camp.agencyOrgId, camp.clientOrgId, created.ownerOrgId].filter((v): v is string =>
              Boolean(v),
            ),
          ),
        ),
        severity,
      };
    });

    if (this.notifications) {
      for (const orgId of tx.notifyOrgs) {
        await this.notifications.dispatchToOrganization({
          organizationId: orgId,
          category: 'sla',
          eventType: 'sla.issue_opened',
          severity: tx.severity === 'critical' || tx.severity === 'high' ? 'critical' : 'warning',
          title: {
            en: `New SLA Issue (${tx.severity}) — ${tx.loaded.summary.slice(0, 90)}`,
            fr: `Nouvel incident SLA (${tx.severity}) — ${tx.loaded.summary.slice(0, 90)}`,
          },
          body: {
            en: `An operational issue was logged (${tx.loaded.type}) and assigned an SLA clock. Review details in Live Monitoring.`,
            fr: `Un incident opérationnel (${tx.loaded.type}) a été créé avec un délai SLA. Consultez les détails dans Suivi Live.`,
          },
          deepLink: '/monitoring',
          entityType: 'issue',
          entityId: tx.loaded.id,
          excludeUserId: actor.userId,
        });
      }
    }
    return tx.loaded;
  }

  private async assertIssueAccess(
    manager: EntityManager,
    auth: AuthorizedMonitoringActor,
    issueId: string,
  ): Promise<IssueEntity> {
    const issue = await manager.getRepository(IssueEntity).findOne({ where: { id: issueId } });
    if (!issue) throw new NotFoundException('Issue not found.');

    const [scope] = await manager.query<
      Array<{ agencyOrgId: string | null; clientOrgId: string | null; partnerOrgId: string | null }>
    >(
      `SELECT
        c.organization_id AS "agencyOrgId",
        c.client_org_id AS "clientOrgId",
        COALESCE(s.organization_id, i.owner_org_id) AS "partnerOrgId"
      FROM issues i
      LEFT JOIN campaigns c ON c.id::text = i.campaign_id
      LEFT JOIN bookings b ON b.id::text = i.booking_id
      LEFT JOIN site_faces f ON f.id::text = b.face_id
      LEFT JOIN billboard_sites s ON s.id::text = f.site_id
      WHERE i.id = $1::uuid`,
      [issueId],
    );
    const allowed =
      (auth.orgType === 'brand' && scope?.clientOrgId === auth.organizationId) ||
      (auth.orgType === 'agency' && scope?.agencyOrgId === auth.organizationId) ||
      (auth.orgType === 'media_partner' && scope?.partnerOrgId === auth.organizationId) ||
      auth.orgType === 'platform';
    if (!allowed) {
      throw new ForbiddenException('You do not have access to this issue.');
    }
    return issue;
  }

  /** Advance an issue through open -> acknowledged -> in_progress -> resolved -> closed. */
  async updateIssueStatus(
    actor: MonitoringActor,
    issueId: string,
    dto: UpdateIssueStatusDto,
  ): Promise<MonitoringIssueSummary> {
    const tx = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor, [
        'brand',
        'agency',
        'media_partner',
        'platform',
      ]);
      const issue = await this.assertIssueAccess(manager, auth, issueId);
      const current = issue.status as IssueLifecycleStatus;
      const allowedNext = VALID_TRANSITIONS[current] ?? [];
      if (dto.status !== current && !allowedNext.includes(dto.status)) {
        throw new BadRequestException(
          `Cannot transition issue from "${current}" to "${dto.status}".`,
        );
      }

      const before = { status: issue.status, resolvedAt: issue.resolvedAt?.toISOString() ?? null };
      issue.status = dto.status;
      if (dto.status === 'resolved' || dto.status === 'closed') {
        issue.resolvedAt = issue.resolvedAt ?? new Date();
      } else {
        issue.resolvedAt = undefined;
      }
      await manager.getRepository(IssueEntity).save(issue);

      if (dto.note?.trim()) {
        const commentRepo = manager.getRepository(IssueCommentEntity);
        await commentRepo.save(
          commentRepo.create({
            issueId: issue.id,
            authorUserId: actor.userId,
            body: `[Status → ${dto.status}] ${dto.note.trim()}`,
          }),
        );
      }

      await this.writeAudit(manager, actor, 'issue.status_changed', 'issue', issue.id, before, {
        status: issue.status,
        resolvedAt: issue.resolvedAt?.toISOString() ?? null,
        note: dto.note?.trim() ?? null,
      });

      const popRecords = issue.popId
        ? await this.popService.loadPopRecords(manager, 'p.id = $1::uuid', [issue.popId])
        : [];
      const [scope] = await manager.query<
        Array<{ agencyOrgId: string | null; clientOrgId: string | null; partnerOrgId: string | null }>
      >(
        `SELECT
          c.organization_id AS "agencyOrgId",
          c.client_org_id AS "clientOrgId",
          COALESCE(s.organization_id, i.owner_org_id) AS "partnerOrgId"
        FROM issues i
        LEFT JOIN campaigns c ON c.id::text = i.campaign_id
        LEFT JOIN bookings b ON b.id::text = i.booking_id
        LEFT JOIN site_faces f ON f.id::text = b.face_id
        LEFT JOIN billboard_sites s ON s.id::text = f.site_id
        WHERE i.id = $1::uuid`,
        [issue.id],
      );
      const [loaded] = await this.loadIssues(
        manager,
        'i.id = $1::uuid',
        [issue.id],
        new Map(popRecords.map((p) => [p.id, p])),
      );
      return {
        loaded,
        notifyOrgs: Array.from(
          new Set(
            [scope?.agencyOrgId, scope?.clientOrgId, scope?.partnerOrgId].filter(
              (v): v is string => Boolean(v),
            ),
          ),
        ),
      };
    });

    if (this.notifications) {
      for (const orgId of tx.notifyOrgs) {
        await this.notifications.dispatchToOrganization({
          organizationId: orgId,
          category: 'sla',
          eventType: 'sla.issue_updated',
          severity: dto.status === 'resolved' || dto.status === 'closed' ? 'success' : 'info',
          title: {
            en: `Issue ${dto.status.replaceAll('_', ' ')} — ${tx.loaded.summary.slice(0, 90)}`,
            fr: `Incident ${dto.status.replaceAll('_', ' ')} — ${tx.loaded.summary.slice(0, 90)}`,
          },
          body: {
            en: dto.note?.trim()
              ? `Status updated to "${dto.status}": ${dto.note.trim()}`
              : `Issue status was updated to "${dto.status}" in Live Monitoring.`,
            fr: dto.note?.trim()
              ? `Statut mis à jour vers « ${dto.status} » : ${dto.note.trim()}`
              : `Le statut de l’incident est passé à « ${dto.status} » dans Suivi Live.`,
          },
          deepLink: '/monitoring',
          entityType: 'issue',
          entityId: tx.loaded.id,
          excludeUserId: actor.userId,
        });
      }
    }
    return tx.loaded;
  }

  /** Post a cross-party comment to an issue resolution thread. */
  async addComment(
    actor: MonitoringActor,
    issueId: string,
    dto: AddIssueCommentDto,
  ): Promise<IssueCommentSummary> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor, [
        'brand',
        'agency',
        'media_partner',
        'platform',
      ]);
      await this.assertIssueAccess(manager, auth, issueId);

      const repo = manager.getRepository(IssueCommentEntity);
      const saved = await repo.save(
        repo.create({
          issueId,
          authorUserId: actor.userId,
          body: dto.body.trim(),
        }),
      );

      await this.writeAudit(manager, actor, 'issue.comment_added', 'issue_comment', saved.id, null, {
        issueId,
        authorUserId: actor.userId,
      });

      return {
        id: saved.id,
        issueId,
        authorUserId: actor.userId,
        authorName: auth.userName,
        authorOrgName: auth.orgName,
        body: saved.body,
        createdAt: saved.createdAt.toISOString(),
      };
    });
  }
}
