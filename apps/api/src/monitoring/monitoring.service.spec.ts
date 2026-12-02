import test from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { MonitoringService } from './monitoring.service';
import { CapabilityResolverService } from '../capabilities/capability-resolver.service';
import { AuditLogEntity } from '../common/entities/audit-log.entity';
import { IssueCommentEntity } from '../common/entities/issue-comment.entity';
import { IssueEntity } from '../common/entities/issue.entity';
import { OrganizationEntity } from '../common/entities/organization.entity';
import { MembershipEntity } from '../auth/entities/membership.entity';
import { UserCapabilityOverrideEntity } from '../auth/entities/user-capability-override.entity';
import { UserEntity } from '../auth/entities/user.entity';

const BRAND_ORG = '11111111-0000-4000-8000-000000000003';
const OTHER_BRAND = '11111111-0000-4000-8000-000000000088';
const AGENCY_ORG = '11111111-0000-4000-8000-000000000002';
const PARTNER_ORG = '11111111-0000-4000-8000-000000000001';
const USER_ID = '22222222-0000-4000-8000-000000000007';
const ISSUE_ID = '14141414-0000-4000-8000-000000000001';
const CAMPAIGN_ID = 'bbbbbbbb-0000-4000-8000-000000000001';

function makeMonitoringHarness(options: {
  orgType?: 'brand' | 'agency' | 'media_partner';
  orgId?: string;
  role?: string;
  issueStatus?: string;
  campaignClientOrgId?: string;
}) {
  const savedIssues: Record<string, unknown>[] = [];
  const savedComments: Record<string, unknown>[] = [];
  const savedAudits: Record<string, unknown>[] = [];
  const orgType = options.orgType ?? 'brand';
  const orgId = options.orgId ?? BRAND_ORG;
  const role = options.role ?? (orgType === 'brand' ? 'client_admin' : 'org_owner');

  const manager = {
    query: async (sql: string) => {
      if (sql.includes('AS "agencyOrgId"') && sql.includes('AS "partnerOrgId"')) {
        return [
          {
            agencyOrgId: AGENCY_ORG,
            clientOrgId: options.campaignClientOrgId ?? BRAND_ORG,
            partnerOrgId: PARTNER_ORG,
          },
        ];
      }
      if (sql.includes('FROM issues i')) {
        return [
          {
            id: ISSUE_ID,
            campaignId: CAMPAIGN_ID,
            campaignName: 'Unilever Sample',
            bookingId: 'dddddddd-0000-4000-8000-000000000002',
            popId: null,
            faceId: '66666666-0000-4000-8000-000000000003',
            faceLabel: 'A',
            siteCode: 'LEK-002',
            siteName: 'Lekki-Epe Expressway LED',
            city: 'Lagos',
            type: 'lighting_issue',
            severity: 'high',
            status: (savedIssues.at(-1)?.status as string) ?? options.issueStatus ?? 'open',
            ownerOrgId: PARTNER_ORG,
            ownerOrgName: 'Accra Outdoor Media',
            summary: 'Dimmed LED panel',
            dueAt: null,
            resolvedAt: (savedIssues.at(-1)?.resolvedAt as Date | undefined) ?? null,
            createdAt: new Date('2026-12-02T12:00:00Z'),
            updatedAt: new Date('2026-12-02T12:00:00Z'),
          },
        ];
      }
      if (sql.includes('FROM issue_comments')) return [];
      return [];
    },
    getRepository: (entity: unknown) => {
      if (entity === OrganizationEntity) {
        return {
          findOne: async () => ({
            id: orgId,
            type: orgType,
            name: 'Unilever West Africa',
            status: 'active',
          }),
        };
      }
      if (entity === MembershipEntity) {
        return { findOne: async () => ({ role, status: 'active' }) };
      }
      if (entity === UserEntity) {
        return { findOne: async () => ({ id: USER_ID, name: 'Funke Adeyemi', status: 'active' }) };
      }
      if (entity === UserCapabilityOverrideEntity) {
        return { find: async () => [] };
      }
      if (entity === IssueEntity) {
        return {
          findOne: async () => ({
            id: ISSUE_ID,
            campaignId: CAMPAIGN_ID,
            status: options.issueStatus ?? 'open',
          }),
          create: (v: Record<string, unknown>) => ({ id: ISSUE_ID, ...v }),
          save: async (v: Record<string, unknown>) => {
            savedIssues.push({ ...v });
            return v;
          },
        };
      }
      if (entity === IssueCommentEntity) {
        return {
          create: (v: Record<string, unknown>) => ({
            id: '15151515-0000-4000-8000-000000000099',
            createdAt: new Date('2026-12-02T13:00:00Z'),
            ...v,
          }),
          save: async (v: Record<string, unknown>) => {
            savedComments.push(v);
            return v;
          },
        };
      }
      if (entity === AuditLogEntity) {
        return {
          create: (v: Record<string, unknown>) => v,
          save: async (v: Record<string, unknown>) => {
            savedAudits.push(v);
            return v;
          },
        };
      }
      throw new Error(`Unexpected entity: ${String(entity)}`);
    },
  };

  const service = new MonitoringService(
    { transaction: async <T>(fn: (m: unknown) => Promise<T>) => fn(manager) } as never,
    new CapabilityResolverService(),
    { loadPopRecords: async () => [] } as never,
  );
  return { service, savedIssues, savedComments, savedAudits };
}

test('updateIssueStatus blocks a different brand organization from accessing another brand issue', async () => {
  const { service } = makeMonitoringHarness({
    orgType: 'brand',
    orgId: OTHER_BRAND,
    campaignClientOrgId: BRAND_ORG,
  });
  await assert.rejects(
    () =>
      service.updateIssueStatus(
        { userId: USER_ID, organizationId: OTHER_BRAND },
        ISSUE_ID,
        { status: 'acknowledged' },
      ),
    ForbiddenException,
  );
});

test('updateIssueStatus enforces lifecycle transitions and writes audit log + optional status note', async () => {
  const { service, savedIssues, savedComments, savedAudits } = makeMonitoringHarness({
    orgType: 'media_partner',
    orgId: PARTNER_ORG,
    issueStatus: 'open',
  });

  await assert.rejects(
    () =>
      service.updateIssueStatus(
        { userId: USER_ID, organizationId: PARTNER_ORG },
        ISSUE_ID,
        { status: 'closed' },
      ),
    BadRequestException,
  );

  const updated = await service.updateIssueStatus(
    { userId: USER_ID, organizationId: PARTNER_ORG },
    ISSUE_ID,
    { status: 'resolved', note: 'LED power module replaced and verified' },
  );
  assert.equal(updated.status, 'resolved');
  assert.ok(savedIssues[0].resolvedAt instanceof Date);
  assert.equal(savedComments.length, 1);
  assert.equal(savedAudits[0].action, 'issue.status_changed');
});
