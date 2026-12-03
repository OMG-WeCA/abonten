import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { MembershipEntity } from '../auth/entities/membership.entity';
import { UserCapabilityOverrideEntity } from '../auth/entities/user-capability-override.entity';
import { UserEntity } from '../auth/entities/user.entity';
import { CapabilityResolverService } from '../capabilities/capability-resolver.service';
import type { DatabaseService } from '../common/database.service';
import { AuditLogEntity } from '../common/entities/audit-log.entity';
import { BillboardSiteEntity } from '../common/entities/billboard-site.entity';
import { MarketEntity } from '../common/entities/market.entity';
import { OrganizationEntity } from '../common/entities/organization.entity';
import type { ExchangeRatesService } from '../inventory/exchange-rates.service';
import { PlatformControlPlaneService } from './platform-control-plane.service';

const ORG_PLATFORM = '11111111-0000-4000-8000-000000000004';
const ORG_PARTNER = '11111111-0000-4000-8000-000000000001';
const USER_ADMIN = '22222222-0000-4000-8000-00000000000b';
const SITE_1 = '33333333-0000-4000-8000-000000000002';

function makeHarness(opts: {
  orgId?: string;
  orgType?: 'platform' | 'media_partner' | 'agency' | 'brand';
  role?: string;
  site?: Partial<BillboardSiteEntity>;
  targetOrg?: Partial<OrganizationEntity>;
  queryHandler?: (sql: string, params?: unknown[]) => unknown[];
}) {
  const orgId = opts.orgId ?? ORG_PLATFORM;
  const orgType = opts.orgType ?? 'platform';
  const role = opts.role ?? 'platform_admin';
  const auditLogs: Array<Record<string, unknown>> = [];
  const savedSites: Array<Partial<BillboardSiteEntity>> = [];
  const savedOrgs: Array<Partial<OrganizationEntity>> = [];
  const savedMarkets: Array<Partial<MarketEntity>> = [];

  const siteState: Partial<BillboardSiteEntity> = {
    id: SITE_1,
    code: 'LEK-002',
    name: 'Lekki-Epe Expressway LED',
    city: 'Lagos',
    country: 'Nigeria',
    status: 'listed',
    rejectionReason: null,
    demoAgencyId: null,
    researchAgencyId: null,
    ...opts.site,
  };

  const targetOrgState: Partial<OrganizationEntity> = {
    id: ORG_PARTNER,
    name: 'Accra Outdoor Media',
    type: 'media_partner',
    status: 'active',
    ...opts.targetOrg,
  };

  const manager = {
    getRepository: (entity: unknown) => {
      if (entity === OrganizationEntity) {
        return {
          findOne: async ({ where }: { where: { id: string; status?: string } }) => {
            if (where.id === orgId) {
              return { id: orgId, name: 'OMG WeCA', type: orgType, status: 'active' };
            }
            if (where.id === targetOrgState.id) return targetOrgState;
            return null;
          },
          save: async (rec: Partial<OrganizationEntity>) => {
            savedOrgs.push({ ...rec });
            return rec;
          },
        };
      }
      if (entity === MembershipEntity) {
        return {
          findOne: async () => ({
            userId: USER_ADMIN,
            organizationId: orgId,
            role,
            status: 'active',
          }),
        };
      }
      if (entity === UserEntity) {
        return {
          findOne: async () => ({ id: USER_ADMIN, name: 'Adaora Obi', status: 'active' }),
        };
      }
      if (entity === UserCapabilityOverrideEntity) {
        return { find: async () => [] };
      }
      if (entity === BillboardSiteEntity) {
        return {
          findOne: async ({ where }: { where: { id: string } }) =>
            where.id === siteState.id ? siteState : null,
          save: async (rec: Partial<BillboardSiteEntity>) => {
            Object.assign(siteState, rec);
            savedSites.push({ ...rec });
            return rec;
          },
        };
      }
      if (entity === MarketEntity) {
        return {
          create: (data: Partial<MarketEntity>) => ({
            id: '55555555-0000-4000-8000-000000000099',
            createdAt: new Date(),
            ...data,
          }),
          save: async (rec: Partial<MarketEntity>) => {
            savedMarkets.push(rec);
            return rec;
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
      throw new Error(`Unexpected repo ${String(entity)}`);
    },
    query: async (sql: string, params?: unknown[]) => {
      if (opts.queryHandler) return opts.queryHandler(sql, params);
      if (sql.includes('FROM billboard_sites s') && sql.includes('WHERE s.id::text = $1::text')) {
        return [
          {
            id: siteState.id,
            code: siteState.code,
            name: siteState.name,
            type: 'billboard',
            format: 'digital_led',
            sub_format: 'led_screen',
            city: siteState.city,
            region: 'Lagos State',
            country: siteState.country,
            address: siteState.address ?? 'Lekki-Epe Expressway',
            latitude: 6.4474,
            longitude: 3.5555,
            width: 12,
            height: 4,
            area: 48,
            units: 'm',
            illumination_type: 'digital',
            illumination_hours: siteState.illuminationHours ?? '18:00-06:00',
            permit_ref: siteState.permitRef ?? 'LASAA-002',
            permit_expires_at: null,
            description: siteState.description ?? null,
            orientation_deg: 90,
            viewing_distance: 150,
            elevation: 8,
            status: siteState.status,
            rejection_reason: siteState.rejectionReason ?? null,
            organization_id: ORG_PARTNER,
            partner_org_name: 'Accra Outdoor Media',
            face_count: '1',
            bookable_face_count: '1',
            active_booking_count: '1',
            confirmed_booking_count: '0',
            pop_count: '1',
            open_issue_count: '1',
            sample_rate_monthly: 1960000,
            sample_currency: 'NGN',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ];
      }
      return [];
    },
  };

  const db = {
    transaction: async <T>(fn: (m: unknown) => Promise<T>) => fn(manager),
  } as unknown as DatabaseService;

  const fx = {
    getSnapshotOrFallback: async () => ({
      source: 'test-fx',
      asOf: '2026-12-03T00:00:00Z',
      indicative: true,
      rates: { USD: 1, NGN: 1550, GHS: 15.5, XAF: 605, XOF: 605, EUR: 0.92 },
    }),
  } as unknown as ExchangeRatesService;

  const service = new PlatformControlPlaneService(db, new CapabilityResolverService(), fx);
  return { service, auditLogs, savedSites, savedOrgs, savedMarkets, siteState };
}

describe('PlatformControlPlaneService — Super Admin Control Plane (SPEC 5.8)', () => {
  it('blocks non-platform tenants (media partner, agency, brand) with ForbiddenException', async () => {
    const partner = makeHarness({
      orgId: ORG_PARTNER,
      orgType: 'media_partner',
      role: 'org_owner',
    });
    await assert.rejects(
      () => partner.service.getOverview({ userId: USER_ADMIN, organizationId: ORG_PARTNER }),
      ForbiddenException,
    );
    await assert.rejects(
      () => partner.service.listBillboards({ userId: USER_ADMIN, organizationId: ORG_PARTNER }, {}),
      ForbiddenException,
    );
  });

  it('moderates billboard status (suspend requires reason, reinstate clears reason) and logs audit rows', async () => {
    const { service, auditLogs } = makeHarness({});

    await assert.rejects(
      () =>
        service.moderateBillboardStatus(
          { userId: USER_ADMIN, organizationId: ORG_PLATFORM },
          SITE_1,
          { action: 'suspend', reason: '' },
        ),
      BadRequestException,
    );

    const suspended = await service.moderateBillboardStatus(
      { userId: USER_ADMIN, organizationId: ORG_PLATFORM },
      SITE_1,
      { action: 'suspend', reason: 'LASAA permit renewal check' },
    );
    assert.equal(suspended.status, 'suspended');
    assert.equal(suspended.rejectionReason, 'LASAA permit renewal check');
    assert.equal(auditLogs[0].action, 'site.suspended');

    const reinstated = await service.moderateBillboardStatus(
      { userId: USER_ADMIN, organizationId: ORG_PLATFORM },
      SITE_1,
      { action: 'reinstate' },
    );
    assert.equal(reinstated.status, 'listed');
    assert.equal(reinstated.rejectionReason, null);
    assert.equal(auditLogs[1].action, 'site.reinstated');
  });

  it('edits billboard listing metadata with before/after audit diff', async () => {
    const { service, auditLogs } = makeHarness({});
    const updated = await service.updateBillboard(
      { userId: USER_ADMIN, organizationId: ORG_PLATFORM },
      SITE_1,
      { name: 'Lekki-Epe Toll LED North', permitRef: 'LASAA-2026-999' },
    );
    assert.equal(updated.name, 'Lekki-Epe Toll LED North');
    assert.equal(updated.permitRef, 'LASAA-2026-999');
    assert.equal(auditLogs[0].action, 'site.admin_updated');
  });

  it('prevents suspending the OMG WeCA platform org while allowing tenant org suspension with audit', async () => {
    const { service, auditLogs } = makeHarness({});

    await assert.rejects(
      () =>
        service.updateOrganizationStatus(
          { userId: USER_ADMIN, organizationId: ORG_PLATFORM },
          ORG_PLATFORM,
          { status: 'suspended' },
        ),
      BadRequestException,
    );

    const res = await service.updateOrganizationStatus(
      { userId: USER_ADMIN, organizationId: ORG_PLATFORM },
      ORG_PARTNER,
      { status: 'suspended', reason: 'Compliance hold' },
    );
    assert.equal(res.status, 'suspended');
    assert.equal(auditLogs[0].action, 'org.status_updated');
  });

  it('adds a new WeCA market reference record and returns live FX snapshot', async () => {
    const { service, savedMarkets, auditLogs } = makeHarness({});
    const created = await service.createMarket(
      { userId: USER_ADMIN, organizationId: ORG_PLATFORM },
      { name: 'Kano Metro', country: 'Nigeria' },
    );
    assert.equal(created.name, 'Kano Metro');
    assert.equal(savedMarkets.length, 1);
    assert.equal(auditLogs[0].action, 'market.created');

    const marketsAndFx = await service.getMarketsAndFx({
      userId: USER_ADMIN,
      organizationId: ORG_PLATFORM,
    });
    assert.equal(marketsAndFx.fxSnapshot.rates.NGN, 1550);
  });
});
