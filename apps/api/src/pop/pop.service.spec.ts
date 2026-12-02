import test from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { evaluateGeofence, haversineMetres, PopService } from './pop.service';
import { CapabilityResolverService } from '../capabilities/capability-resolver.service';
import { AuditLogEntity } from '../common/entities/audit-log.entity';
import { IssueEntity } from '../common/entities/issue.entity';
import { OrganizationEntity } from '../common/entities/organization.entity';
import { ProofOfPerformanceEntity } from '../common/entities/proof-of-performance.entity';
import { MembershipEntity } from '../auth/entities/membership.entity';
import { UserCapabilityOverrideEntity } from '../auth/entities/user-capability-override.entity';
import { UserEntity } from '../auth/entities/user.entity';

const PARTNER_ORG = '11111111-0000-4000-8000-000000000001';
const OTHER_PARTNER = '11111111-0000-4000-8000-000000000099';
const PARTNER_USER = '22222222-0000-4000-8000-000000000003';
const BOOKING_ID = 'dddddddd-0000-4000-8000-000000000001';
const FACE_ID = '66666666-0000-4000-8000-000000000001';
const CAMPAIGN_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const POP_ID = '12121212-0000-4000-8000-000000000001';

function makePopHarness(options: {
  actorOrgId?: string;
  bookingPartnerOrgId?: string;
  existingClientRecordIdPop?: string | null;
}) {
  const savedPops: Record<string, unknown>[] = [];
  const savedIssues: Record<string, unknown>[] = [];
  const savedAudits: Record<string, unknown>[] = [];
  const actorOrgId = options.actorOrgId ?? PARTNER_ORG;

  const manager = {
    query: async (sql: string) => {
      if (sql.includes('AS "bookingStatus"') && sql.includes('AS "partnerOrgId"')) {
        return [
          {
            bookingId: BOOKING_ID,
            bookingStatus: 'confirmed',
            faceId: FACE_ID,
            campaignId: CAMPAIGN_ID,
            partnerOrgId: options.bookingPartnerOrgId ?? PARTNER_ORG,
            siteCode: 'IKO-001',
            siteName: 'Ikorodu Road Mega',
            faceLabel: 'A',
            siteLatitude: 6.6052,
            siteLongitude: 3.3551,
          },
        ];
      }
      if (sql.includes("integrity_flags->>'clientRecordId'")) {
        return options.existingClientRecordIdPop ? [{ id: options.existingClientRecordIdPop }] : [];
      }
      if (sql.includes('FROM proofs_of_performance p')) {
        const last = savedPops.at(-1);
        return [
          {
            id: POP_ID,
            bookingId: BOOKING_ID,
            campaignId: CAMPAIGN_ID,
            campaignName: 'Unilever Sample',
            faceId: FACE_ID,
            faceLabel: 'A',
            siteId: '33333333-0000-4000-8000-000000000001',
            siteCode: 'IKO-001',
            siteName: 'Ikorodu Road Mega',
            city: 'Lagos',
            country: 'NG',
            siteLatitude: 6.6052,
            siteLongitude: 3.3551,
            checkDate: '2026-12-03',
            status: (last?.status as string) ?? 'intact',
            conditionNotes: (last?.conditionNotes as string) ?? null,
            latitude: (last?.latitude as number) ?? 6.60525,
            longitude: (last?.longitude as number) ?? 3.35512,
            capturedAt: new Date('2026-12-03T08:42:00Z'),
            deviceId: 'field-1',
            syncState: 'synced',
            integrityFlags: (last?.integrityFlags as Record<string, unknown>) ?? {},
            linkedIssueId: savedIssues.length ? '14141414-0000-4000-8000-000000000001' : null,
            createdAt: new Date('2026-12-03T08:42:00Z'),
          },
        ];
      }
      if (sql.includes('FROM pop_photos')) return [];
      return [];
    },
    getRepository: (entity: unknown) => {
      if (entity === OrganizationEntity) {
        return {
          findOne: async () => ({
            id: actorOrgId,
            type: 'media_partner',
            name: 'Accra Outdoor Media',
            status: 'active',
          }),
        };
      }
      if (entity === MembershipEntity) {
        return { findOne: async () => ({ role: 'field_operator', status: 'active' }) };
      }
      if (entity === UserEntity) {
        return { findOne: async () => ({ id: PARTNER_USER, name: 'Akosua Mensah', status: 'active' }) };
      }
      if (entity === UserCapabilityOverrideEntity) {
        return { find: async () => [] };
      }
      if (entity === ProofOfPerformanceEntity) {
        return {
          create: (v: Record<string, unknown>) => ({ id: POP_ID, ...v }),
          save: async (v: Record<string, unknown>) => {
            savedPops.push(v);
            return v;
          },
        };
      }
      if (entity === IssueEntity) {
        return {
          create: (v: Record<string, unknown>) => ({
            id: '14141414-0000-4000-8000-000000000001',
            ...v,
          }),
          save: async (v: Record<string, unknown>) => {
            savedIssues.push(v);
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

  const service = new PopService(
    { transaction: async <T>(fn: (m: unknown) => Promise<T>) => fn(manager) } as never,
    new CapabilityResolverService(),
    { store: async () => '', read: async () => Buffer.alloc(0) } as never,
  );
  return { service, savedPops, savedIssues, savedAudits };
}

test('evaluateGeofence classifies <=250m as verified, <=1000m as warning, >1000m as out_of_range', () => {
  assert.ok(haversineMetres(6.6052, 3.3551, 6.6054, 3.3552) < 50);
  assert.equal(evaluateGeofence(6.6052, 3.3551, 6.6054, 3.3552).geofenceStatus, 'verified');
  assert.equal(evaluateGeofence(6.6052, 3.3551, 6.6095, 3.3551).geofenceStatus, 'warning');
  assert.equal(evaluateGeofence(6.6052, 3.3551, 6.625, 3.3551).geofenceStatus, 'out_of_range');
  assert.equal(evaluateGeofence(6.6052, 3.3551, null, null).geofenceStatus, 'missing');
});

test('createPopCheck blocks a different media partner from submitting POP on unowned site', async () => {
  const { service } = makePopHarness({
    actorOrgId: OTHER_PARTNER,
    bookingPartnerOrgId: PARTNER_ORG,
  });
  await assert.rejects(
    () =>
      service.createPopCheck(
        { userId: PARTNER_USER, organizationId: OTHER_PARTNER },
        { bookingId: BOOKING_ID, status: 'intact', latitude: 6.6052, longitude: 3.3551 },
      ),
    ForbiddenException,
  );
});

test('createPopCheck auto-creates a high-severity Issue and audit entries for non-intact POP', async () => {
  const { service, savedPops, savedIssues, savedAudits } = makePopHarness({});
  const result = await service.createPopCheck(
    { userId: PARTNER_USER, organizationId: PARTNER_ORG },
    {
      bookingId: BOOKING_ID,
      status: 'site_down',
      conditionNotes: 'Power outage on digital board',
      latitude: 6.60525,
      longitude: 3.35512,
    },
  );
  assert.equal(savedPops.length, 1);
  assert.equal(savedIssues.length, 1);
  assert.equal(savedIssues[0].type, 'site_down');
  assert.equal(savedIssues[0].severity, 'high');
  assert.equal(savedAudits.map((a) => a.action).join(','), 'pop.created,issue.auto_created');
  assert.equal(result.integrity.geofenceStatus, 'verified');
});

test('createPopCheck deduplicates offline sync retries via clientRecordId', async () => {
  const { service, savedPops } = makePopHarness({ existingClientRecordIdPop: POP_ID });
  const result = await service.createPopCheck(
    { userId: PARTNER_USER, organizationId: PARTNER_ORG },
    { bookingId: BOOKING_ID, status: 'intact', clientRecordId: 'offline-device-1-check-99' },
  );
  assert.equal(result.id, POP_ID);
  assert.equal(savedPops.length, 0, 'idempotent retry must not insert a duplicate POP row');
});

test('uploadPopPhoto rejects non-image payload', async () => {
  const { service } = makePopHarness({});
  await assert.rejects(
    () =>
      service.uploadPopPhoto(
        { userId: PARTNER_USER, organizationId: PARTNER_ORG },
        POP_ID,
        { buffer: Buffer.from('not-an-image'), mimetype: 'text/plain' },
        'creative_visible',
      ),
    BadRequestException,
  );
});
