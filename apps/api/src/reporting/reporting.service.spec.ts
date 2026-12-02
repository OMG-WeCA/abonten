import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CapabilityResolverService } from '../capabilities/capability-resolver.service';
import { AuditLogEntity } from '../common/entities/audit-log.entity';
import { OrganizationEntity } from '../common/entities/organization.entity';
import { ReportDefinitionEntity } from '../common/entities/report-definition.entity';
import { ReportRunEntity } from '../common/entities/report-run.entity';
import { MembershipEntity } from '../auth/entities/membership.entity';
import { UserCapabilityOverrideEntity } from '../auth/entities/user-capability-override.entity';
import { UserEntity } from '../auth/entities/user.entity';
import type { DatabaseService } from '../common/database.service';
import type { StorageService } from '../common/storage.service';
import { buildCsvBuffer, buildExecutivePdf, escapeCsvCell } from './pdf-report.builder';
import { ReportingService } from './reporting.service';

const ORG_AGENCY = '11111111-0000-4000-8000-000000000002';
const ORG_BRAND = '11111111-0000-4000-8000-000000000003';
const ORG_PARTNER = '11111111-0000-4000-8000-000000000001';
const ORG_PLATFORM = '11111111-0000-4000-8000-000000000004';
const USER_ID = '22222222-0000-4000-8000-000000000004';
const CAMPAIGN_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const BOOKING_1 = 'dddddddd-0000-4000-8000-000000000001';
const BOOKING_2 = 'dddddddd-0000-4000-8000-000000000002';

interface MockFixture {
  orgType: 'brand' | 'agency' | 'media_partner' | 'platform';
  orgId: string;
  role: string;
  queryHandler?: (sql: string, params?: unknown[]) => unknown[];
  existingRuns?: ReportRunEntity[];
  existingDefs?: ReportDefinitionEntity[];
}

function makeHarness(fixture: MockFixture) {
  const storedObjects = new Map<string, { buffer: Buffer; contentType: string }>();
  const savedRuns: ReportRunEntity[] = [...(fixture.existingRuns ?? [])];
  const savedDefs: ReportDefinitionEntity[] = [...(fixture.existingDefs ?? [])];
  const auditLogs: Array<Record<string, unknown>> = [];
  const recordedQueries: Array<{ sql: string; params?: unknown[] }> = [];

  const storage = {
    store: async (ref: string, buffer: Buffer, contentType: string) => {
      storedObjects.set(ref, { buffer, contentType });
      return ref;
    },
    read: async (ref: string) => {
      const hit = storedObjects.get(ref);
      if (!hit) throw new Error('ENOENT');
      return hit.buffer;
    },
    remove: async (ref: string) => {
      storedObjects.delete(ref);
    },
  } as unknown as StorageService;

  const manager = {
    getRepository: (entity: unknown) => {
      if (entity === OrganizationEntity) {
        return {
          findOne: async ({ where }: { where: { id: string } }) =>
            where.id === fixture.orgId
              ? { id: fixture.orgId, type: fixture.orgType, name: `Test ${fixture.orgType}`, status: 'active' }
              : null,
        };
      }
      if (entity === MembershipEntity) {
        return {
          findOne: async () => ({
            userId: USER_ID,
            organizationId: fixture.orgId,
            role: fixture.role,
            status: 'active',
          }),
        };
      }
      if (entity === UserEntity) {
        return {
          findOne: async () => ({ id: USER_ID, name: 'Test User', status: 'active' }),
        };
      }
      if (entity === UserCapabilityOverrideEntity) {
        return { find: async () => [] };
      }
      if (entity === ReportRunEntity) {
        return {
          create: (data: Partial<ReportRunEntity>) => ({
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
          }),
          save: async (rec: ReportRunEntity) => {
            savedRuns.push(rec);
            return rec;
          },
          find: async ({ where }: { where: { ownerOrgId: string } }) =>
            savedRuns.filter((r) => r.ownerOrgId === where.ownerOrgId),
          findOne: async ({ where }: { where: { id: string; ownerOrgId: string } }) =>
            savedRuns.find((r) => r.id === where.id && r.ownerOrgId === where.ownerOrgId) ?? null,
        };
      }
      if (entity === ReportDefinitionEntity) {
        return {
          create: (data: Partial<ReportDefinitionEntity>) => ({
            id: '16161616-0000-4000-8000-000000000099',
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
          }),
          save: async (rec: ReportDefinitionEntity) => {
            savedDefs.push(rec);
            return rec;
          },
          find: async ({ where }: { where: { ownerOrgId: string } }) =>
            savedDefs.filter((d) => d.ownerOrgId === where.ownerOrgId),
          findOne: async ({ where }: { where: { id: string; ownerOrgId: string } }) =>
            savedDefs.find((d) => d.id === where.id && d.ownerOrgId === where.ownerOrgId) ?? null,
          delete: async ({ id, ownerOrgId }: { id: string; ownerOrgId: string }) => {
            const idx = savedDefs.findIndex((d) => d.id === id && d.ownerOrgId === ownerOrgId);
            if (idx >= 0) savedDefs.splice(idx, 1);
            return { affected: idx >= 0 ? 1 : 0 };
          },
        };
      }
      if (entity === AuditLogEntity) {
        return {
          create: (data: Record<string, unknown>) => data,
          save: async (rec: Record<string, unknown>) => {
            auditLogs.push(rec);
            return rec;
          },
        };
      }
      throw new Error(`Unexpected repo: ${String(entity)}`);
    },
    query: async (sql: string, params?: unknown[]) => {
      recordedQueries.push({ sql, params });
      return fixture.queryHandler ? fixture.queryHandler(sql, params) : [];
    },
  };

  const db = {
    transaction: async <T>(fn: (m: unknown) => Promise<T>) => fn(manager),
  } as unknown as DatabaseService;

  const service = new ReportingService(db, new CapabilityResolverService(), storage);
  return { service, storedObjects, savedRuns, savedDefs, auditLogs, recordedQueries };
}

describe('PDF & CSV Report Builders (SPEC 5.7)', () => {
  it('neutralizes CSV formula triggers and escapes RFC-4180 delimiters', () => {
    assert.equal(escapeCsvCell('=HYPERLINK("http://evil")'), `"'=HYPERLINK(""http://evil"")"`);
    assert.equal(escapeCsvCell('+2+3'), "'+2+3");
    assert.equal(escapeCsvCell('-cmd'), "'-cmd");
    assert.equal(escapeCsvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(escapeCsvCell('Lagos, Nigeria'), '"Lagos, Nigeria"');
    const csv = buildCsvBuffer(['Site', 'Notes'], [['IKO-001', '=1+1']]).toString('utf8');
    assert.match(csv, /^Site,Notes\r\nIKO-001,'=1\+1\r\n$/);
  });

  it('produces a valid multi-page PDF 1.4 buffer with accurate xref table', () => {
    const rows = Array.from({ length: 42 }, (_, i) => [
      `SITE-${String(i + 1).padStart(3, '0')} - Lagos Billboard (Face A)`,
      'Lagos',
      'CONFIRMED',
      'intact (40m)',
      'NGN 1,500,000',
      '0 open',
    ]);
    const pdf = buildExecutivePdf({
      title: 'Campaign Delivery Report — Unilever (Q4)',
      subtitle: 'Agency: mediaReach OMD Lagos · Brand: Unilever West Africa',
      organizationName: 'mediaReach OMD Lagos',
      generatedAtIso: '2026-12-02T19:30:00.000Z',
      kpis: [
        { label: 'POP Compliance', value: '100%', sublabel: '42/42 intact', accent: 'green' },
        { label: 'Issued Spend', value: 'NGN 63,000,000', accent: 'red' },
      ],
      sectionTitle: 'Per-Face Delivery',
      columns: [
        { header: 'Site & Face', width: 150 },
        { header: 'City', width: 65 },
        { header: 'Booking', width: 65 },
        { header: 'Latest POP', width: 85 },
        { header: 'Rate / Issued', width: 95 },
        { header: 'Issues', width: 55 },
      ],
      rows,
      summaryLines: ['Verified against immutable POP checks.'],
    });

    const text = pdf.toString('latin1');
    assert.ok(text.startsWith('%PDF-1.4\n'), 'PDF must start with %PDF-1.4 header');
    assert.ok(text.includes('/Count 2'), '42 rows should paginate cleanly across 2 pages');
    assert.ok(text.includes('Page 1 of 2'));
    assert.ok(text.includes('Page 2 of 2'));
    assert.ok(text.includes('xref\n') && text.includes('%%EOF\n'));
  });
});

describe('ReportingService — RBAC, Multi-Tenant Isolation & Exports', () => {
  it('scopes campaign delivery reports by client_org_id for Brand Clients and reconciles POP & VAT', async () => {
    const { service, recordedQueries } = makeHarness({
      orgType: 'brand',
      orgId: ORG_BRAND,
      role: 'client_viewer',
      queryHandler: (sql) => {
        if (sql.includes('FROM campaigns c')) {
          return [
            {
              id: CAMPAIGN_ID,
              name: 'Unilever OMO Lagos Q4 Burst',
              status: 'active',
              currency: 'NGN',
              total_budget: 4920000,
              flight_start: '2026-11-01T00:00:00Z',
              flight_end: '2026-11-28T00:00:00Z',
              agency_org_name: 'mediaReach OMD Lagos',
              client_org_name: 'Unilever West Africa',
            },
          ];
        }
        if (sql.includes('FROM campaign_items ci')) {
          return [
            {
              booking_id: BOOKING_1,
              campaign_item_id: 'c1',
              site_id: 's1',
              site_code: 'IKO-001',
              site_name: 'Ikorodu Road Mega',
              city: 'Lagos',
              country: 'Nigeria',
              format: 'static',
              face_id: 'f1',
              face_label: 'Face A',
              width: 8,
              height: 3,
              units: 'm',
              partner_org_name: 'Accra Outdoor Media',
              booking_status: 'confirmed',
              start_date: '2026-11-01',
              end_date: '2026-11-28',
              rate: 1680000,
              currency: 'NGN',
              fx_rate_ref: 1550,
              quote_status: 'issued',
              quote_subtotal: 1680000,
              quote_taxes: 126000,
              quote_total: 1806000,
              quote_fx: 1550,
            },
            {
              booking_id: BOOKING_2,
              campaign_item_id: 'c2',
              site_id: 's2',
              site_code: 'LEK-002',
              site_name: 'Lekki-Epe LED',
              city: 'Lagos',
              country: 'Nigeria',
              format: 'digital_led',
              face_id: 'f2',
              face_label: 'Face A',
              width: 12,
              height: 4,
              units: 'm',
              partner_org_name: 'Accra Outdoor Media',
              booking_status: 'held',
              start_date: '2026-11-01',
              end_date: '2026-11-28',
              rate: 1960000,
              currency: 'NGN',
              fx_rate_ref: 1550,
              quote_status: 'draft',
              quote_subtotal: 1960000,
              quote_taxes: 147000,
              quote_total: 2107000,
              quote_fx: 1550,
            },
          ];
        }
        if (sql.includes('FROM proofs_of_performance')) {
          return [
            {
              booking_id: BOOKING_1,
              status: 'intact',
              captured_at: '2026-12-01T10:00:00Z',
              created_at: '2026-12-01T10:00:00Z',
              integrity_flags: { distanceMetres: 38, geofenceStatus: 'verified' },
            },
          ];
        }
        if (sql.includes('FROM issues')) {
          return [
            {
              booking_id: BOOKING_2,
              status: 'in_progress',
              severity: 'high',
              due_at: new Date(Date.now() - 3600_000).toISOString(), // breached
            },
          ];
        }
        return [];
      },
    });

    const report = await service.getCampaignDeliveryReport({
      userId: USER_ID,
      organizationId: ORG_BRAND,
    });

    assert.ok(recordedQueries[0].sql.includes('c.client_org_id = $1'));
    assert.deepEqual(recordedQueries[0].params, [ORG_BRAND]);
    assert.equal(report.summary.totalFaces, 2);
    assert.equal(report.summary.confirmedFaces, 1);
    assert.equal(report.summary.heldFaces, 1);
    assert.equal(report.summary.popCompliancePct, 50);
    assert.equal(report.summary.issuedSubtotal, 1680000);
    assert.equal(report.summary.issuedTaxes, 126000);
    assert.equal(report.summary.pipelineSubtotal, 1960000);
    assert.equal(report.summary.openIssues, 1);
    assert.equal(report.summary.breachedSlaIssues, 1);
  });

  it('forbids Media Partners from querying Campaign Delivery and Brand Clients from Partner Utilization', async () => {
    const partnerHarness = makeHarness({
      orgType: 'media_partner',
      orgId: ORG_PARTNER,
      role: 'org_owner',
    });
    await assert.rejects(
      () =>
        partnerHarness.service.getCampaignDeliveryReport({
          userId: USER_ID,
          organizationId: ORG_PARTNER,
        }),
      ForbiddenException,
    );

    const brandHarness = makeHarness({
      orgType: 'brand',
      orgId: ORG_BRAND,
      role: 'org_owner',
    });
    await assert.rejects(
      () =>
        brandHarness.service.getPartnerUtilizationReport({
          userId: USER_ID,
          organizationId: ORG_BRAND,
        }),
      ForbiddenException,
    );
  });

  it('computes Partner Utilization occupancy, idle markets, and multi-currency rollups', async () => {
    const { service } = makeHarness({
      orgType: 'media_partner',
      orgId: ORG_PARTNER,
      role: 'org_owner',
      queryHandler: () => [
        {
          site_id: 's1',
          site_code: 'IKO-001',
          site_name: 'Ikorodu Road Mega',
          city: 'Lagos',
          country: 'Nigeria',
          format: 'static',
          lifecycle_status: 'listed',
          total_faces: '2',
          booked_faces: '1',
          active_booking_count: '1',
          confirmed_booking_count: '1',
          held_booking_count: '0',
          requested_booking_count: '0',
          confirmed_revenue: '1680000',
          confirmed_taxes: '126000',
          pipeline_revenue: '0',
          currency: 'NGN',
          pop_check_count: '1',
          checked_booking_count: '1',
          open_issue_count: '0',
        },
        {
          site_id: 's2',
          site_code: 'GRA-001',
          site_name: 'Graphic Road Billboard',
          city: 'Accra',
          country: 'Ghana',
          format: 'static',
          lifecycle_status: 'listed',
          total_faces: '2',
          booked_faces: '0',
          active_booking_count: '0',
          confirmed_booking_count: '0',
          held_booking_count: '0',
          requested_booking_count: '0',
          confirmed_revenue: '0',
          confirmed_taxes: '0',
          pipeline_revenue: '0',
          currency: 'GHS',
          pop_check_count: '0',
          checked_booking_count: '0',
          open_issue_count: '0',
        },
      ],
    });

    const report = await service.getPartnerUtilizationReport({
      userId: USER_ID,
      organizationId: ORG_PARTNER,
    });

    assert.equal(report.summary.totalBookableFaces, 4);
    assert.equal(report.summary.bookedFaces, 1);
    assert.equal(report.summary.idleFaces, 3);
    assert.equal(report.summary.occupancyPct, 25);
    assert.equal(report.summary.popCompliancePct, 100);
    assert.deepEqual(report.idleMarketNames, ['Accra']);
    assert.equal(report.summary.revenueByCurrency[0].confirmedTotal, 1806000);
  });

  it('enforces Platform Admin RBAC on Marketplace Analytics', async () => {
    const agencyHarness = makeHarness({
      orgType: 'agency',
      orgId: ORG_AGENCY,
      role: 'org_owner',
    });
    await assert.rejects(
      () =>
        agencyHarness.service.getMarketplaceAnalyticsReport({
          userId: USER_ID,
          organizationId: ORG_AGENCY,
        }),
      ForbiddenException,
    );

    const platformHarness = makeHarness({
      orgType: 'platform',
      orgId: ORG_PLATFORM,
      role: 'platform_admin',
      queryHandler: (sql) => {
        if (sql.includes('FROM organizations')) {
          return [{ total: '4', media_partners: '1', agencies: '1', brands: '1', platform: '1' }];
        }
        if (sql.includes('FROM billboard_sites')) {
          return [{ total_sites: '212', listed_sites: '208', pending_approval_sites: '2', total_faces: '220', bookable_faces: '214', markets_covered: '5' }];
        }
        if (sql.includes('FROM bookings b') && !sql.includes('GROUP BY')) {
          return [{ total_campaigns: '1', active_campaigns: '1', total_bookings: '3', confirmed_bookings: '1', held_bookings: '1', requested_bookings: '1' }];
        }
        if (sql.includes('GROUP BY')) {
          return [{ currency: 'NGN', confirmed_subtotal: '1680000', confirmed_taxes: '126000', pipeline_subtotal: '3240000' }];
        }
        return [{ total_pop_checks: '2', intact_checks: '1', exception_checks: '1', total_issues: '1', open_issues: '1', resolved_issues: '0' }];
      },
    });

    const analytics = await platformHarness.service.getMarketplaceAnalyticsReport({
      userId: USER_ID,
      organizationId: ORG_PLATFORM,
    });
    assert.equal(analytics.inventory.listedSites, 208);
    assert.equal(analytics.commercial.gmvByCurrency[0].confirmedTotal, 1806000);
    assert.equal(analytics.compliance.popIntactPct, 50);
  });

  it('persists PDF exports in storage, writes audit log, and blocks cross-tenant downloads', async () => {
    const { service, storedObjects, savedRuns, auditLogs } = makeHarness({
      orgType: 'agency',
      orgId: ORG_AGENCY,
      role: 'planner',
      queryHandler: (sql) => {
        if (sql.includes('FROM campaigns c')) {
          return [
            {
              id: CAMPAIGN_ID,
              name: 'Unilever OMO Lagos Q4',
              status: 'active',
              currency: 'NGN',
              total_budget: 4920000,
              flight_start: '2026-11-01',
              flight_end: '2026-11-28',
              agency_org_name: 'mediaReach OMD Lagos',
              client_org_name: 'Unilever West Africa',
            },
          ];
        }
        return [];
      },
    });

    const run = await service.createExport(
      { userId: USER_ID, organizationId: ORG_AGENCY },
      { kind: 'campaign_delivery', format: 'pdf', campaignId: CAMPAIGN_ID },
    );

    assert.equal(run.status, 'completed');
    assert.equal(run.format, 'pdf');
    assert.equal(savedRuns.length, 1);
    assert.equal(storedObjects.size, 1);
    assert.equal(auditLogs.length, 1);
    assert.equal(auditLogs[0].action, 'report.exported');

    const dl = await service.downloadRun(
      { userId: USER_ID, organizationId: ORG_AGENCY },
      run.id,
    );
    assert.equal(dl.contentType, 'application/pdf');
    assert.ok(dl.buffer.toString('latin1').startsWith('%PDF-1.4'));

    // Cross-tenant download attempt must fail
    const otherTenant = makeHarness({
      orgType: 'brand',
      orgId: ORG_BRAND,
      role: 'client_viewer',
      existingRuns: savedRuns,
    });
    await assert.rejects(
      () => otherTenant.service.downloadRun({ userId: USER_ID, organizationId: ORG_BRAND }, run.id),
      NotFoundException,
    );
  });

  it('creates and deletes recurring schedules with audit log entries', async () => {
    const { service, savedDefs, auditLogs } = makeHarness({
      orgType: 'agency',
      orgId: ORG_AGENCY,
      role: 'org_owner',
      queryHandler: () => [{ id: CAMPAIGN_ID, name: 'Unilever OMO Lagos Q4' }],
    });

    const created = await service.createSchedule(
      { userId: USER_ID, organizationId: ORG_AGENCY },
      {
        kind: 'campaign_delivery',
        format: 'pdf',
        cadence: 'weekly',
        title: 'Monday Exec Digest',
        campaignId: CAMPAIGN_ID,
        recipients: ['chidi@mediareach.com'],
      },
    );

    assert.equal(created.schedule, '0 8 * * 1');
    assert.equal(created.campaignName, 'Unilever OMO Lagos Q4');
    assert.equal(savedDefs.length, 1);
    assert.equal(auditLogs[0].action, 'report.schedule_created');

    const deleted = await service.deleteSchedule(
      { userId: USER_ID, organizationId: ORG_AGENCY },
      created.id,
    );
    assert.equal(deleted.deleted, true);
    assert.equal(savedDefs.length, 0);
    assert.equal(auditLogs[1].action, 'report.schedule_deleted');
  });
});
