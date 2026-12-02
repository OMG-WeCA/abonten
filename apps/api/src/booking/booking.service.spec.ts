import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { BookingService } from './booking.service';
import { CapabilityResolverService } from '../capabilities/capability-resolver.service';
import { ExchangeRatesService } from '../inventory/exchange-rates.service';
import { AuditLogEntity } from '../common/entities/audit-log.entity';
import { BillboardSiteEntity } from '../common/entities/billboard-site.entity';
import { BookingEntity } from '../common/entities/booking.entity';
import { CampaignEntity } from '../common/entities/campaign.entity';
import { CampaignItemEntity } from '../common/entities/campaign-item.entity';
import { OrganizationEntity } from '../common/entities/organization.entity';
import { QuoteEntity } from '../common/entities/quote.entity';
import { RateCardEntity } from '../common/entities/rate-card.entity';
import { SiteFaceEntity } from '../common/entities/site-face.entity';
import { MembershipEntity } from '../auth/entities/membership.entity';
import { UserCapabilityOverrideEntity } from '../auth/entities/user-capability-override.entity';
import { UserEntity } from '../auth/entities/user.entity';

const AGENCY_ORG = '11111111-0000-4000-8000-000000000002';
const PARTNER_ORG = '11111111-0000-4000-8000-000000000001';
const OTHER_PARTNER_ORG = '11111111-0000-4000-8000-000000000099';
const AGENCY_USER = '22222222-0000-4000-8000-000000000006';
const PARTNER_USER = '22222222-0000-4000-8000-000000000001';
const FACE_ID = '66666666-0000-4000-8000-000000000001';
const SITE_ID = '33333333-0000-4000-8000-000000000001';
const BOOKING_ID = 'dddddddd-0000-4000-8000-000000000001';
const ITEM_ID = 'cccccccc-0000-4000-8000-000000000001';
const CAMPAIGN_ID = 'bbbbbbbb-0000-4000-8000-000000000001';

function makeHarness(options: {
  actorOrgType?: 'agency' | 'media_partner';
  actorRole?: string;
  actorOrgId?: string;
  overlapRows?: Array<{ id: string; status: string; startDate: string; endDate: string }>;
  blackoutRows?: Array<{ id: string; reason: string; startDate: string; endDate: string }>;
  existingBooking?: Partial<BookingEntity> | null;
  ownershipPartnerOrgId?: string;
  existingQuote?: Partial<QuoteEntity> | null;
}) {
  const savedAudit: Record<string, unknown>[] = [];
  const savedBookings: Record<string, unknown>[] = [];
  const savedQuotes: Record<string, unknown>[] = [];
  const executedQueries: Array<{ sql: string; params: unknown[] }> = [];

  const orgType = options.actorOrgType ?? 'agency';
  const orgId = options.actorOrgId ?? (orgType === 'agency' ? AGENCY_ORG : PARTNER_ORG);
  const role = options.actorRole ?? (orgType === 'agency' ? 'planner_admin' : 'org_owner');

  const bookingRecord =
    options.existingBooking === undefined
      ? {
          id: BOOKING_ID,
          campaignItemId: ITEM_ID,
          faceId: FACE_ID,
          startDate: '2026-12-03',
          endDate: '2026-12-31',
          status: 'requested',
          rate: 1680000,
          currency: 'NGN',
          fxRateRef: 1550,
        }
      : options.existingBooking;

  const quoteRecord =
    options.existingQuote === undefined
      ? {
          id: 'eeeeeeee-0000-4000-8000-000000000001',
          campaignId: CAMPAIGN_ID,
          bookingId: BOOKING_ID,
          currency: 'NGN',
          subtotal: 1680000,
          taxes: 126000,
          total: 1806000,
          fxRateRef: 1550,
          status: 'draft',
          lineItems: {},
        }
      : options.existingQuote;

  const manager = {
    query: async (sql: string, params: unknown[] = []) => {
      executedQueries.push({ sql, params });
      if (sql.includes('UPDATE bookings') && sql.includes("hold_expires_at <= now()")) {
        return [];
      }
      if (sql.includes('FOR UPDATE')) {
        return [{ id: FACE_ID }];
      }
      if (sql.includes('AS "campaignItemId"') && sql.includes('FROM bookings b')) {
        return [
          {
            id: BOOKING_ID,
            campaignItemId: ITEM_ID,
            campaignId: CAMPAIGN_ID,
            campaignName: 'Unilever Test',
            agencyOrgId: AGENCY_ORG,
            agencyOrgName: 'mediaReach OMD Lagos',
            clientOrgId: null,
            clientName: null,
            faceId: FACE_ID,
            faceLabel: 'A',
            siteId: SITE_ID,
            siteCode: 'LOS-IKD-001',
            siteName: 'Ikorodu Road Maryland Gantry',
            city: 'Lagos',
            country: 'NG',
            format: 'static',
            width: 8,
            height: 3,
            units: 'm',
            partnerOrgId: PARTNER_ORG,
            partnerOrgName: 'Accra Outdoor Media',
            startDate: '2026-12-03',
            endDate: '2026-12-31',
            status: (savedBookings.at(-1)?.status as string) ?? bookingRecord?.status ?? 'requested',
            holdExpiresAt: (savedBookings.at(-1)?.holdExpiresAt as Date | undefined) ?? null,
            rate: (savedBookings.at(-1)?.rate as number | undefined) ?? 1680000,
            currency: 'NGN',
            fxRateRef: 1550,
            cancelledReason: (savedBookings.at(-1)?.cancelledReason as string | undefined) ?? null,
            conflictCount: 0,
            blackoutCount: 0,
            createdAt: new Date('2026-12-02T12:00:00Z'),
            updatedAt: new Date('2026-12-02T12:00:00Z'),
          },
        ];
      }
      if (sql.includes('FROM bookings') && sql.includes("status IN ('held', 'confirmed', 'live')")) {
        return options.overlapRows ?? [];
      }
      if (sql.includes('FROM face_blackouts')) {
        return options.blackoutRows ?? [];
      }
      if (sql.includes('AS "partnerOrgId"') && sql.includes('AS "campaignId"')) {
        return [
          {
            partnerOrgId: options.ownershipPartnerOrgId ?? PARTNER_ORG,
            agencyOrgId: AGENCY_ORG,
            campaignId: CAMPAIGN_ID,
            country: 'NG',
            siteCode: 'LOS-IKD-001',
            siteName: 'Ikorodu Road Maryland Gantry',
            faceLabel: 'A',
          },
        ];
      }
      if (sql.includes('SELECT b.status') && sql.includes('JOIN campaign_items')) {
        return [{ status: (bookingRecord?.status as string) ?? 'booking' }];
      }
      return [];
    },
    getRepository: (entity: unknown) => {
      if (entity === OrganizationEntity) {
        return {
          findOne: async () => ({
            id: orgId,
            type: orgType,
            name: orgType === 'agency' ? 'mediaReach OMD Lagos' : 'Accra Outdoor Media',
            status: 'active',
            defaultCurrency: 'NGN',
          }),
        };
      }
      if (entity === MembershipEntity) {
        return { findOne: async () => ({ role, status: 'active' }) };
      }
      if (entity === UserEntity) {
        return { findOne: async () => ({ id: AGENCY_USER, status: 'active' }) };
      }
      if (entity === UserCapabilityOverrideEntity) {
        return { find: async () => [] };
      }
      if (entity === SiteFaceEntity) {
        return {
          createQueryBuilder: () => ({
            where: () => ({
              getMany: async () => [
                {
                  id: FACE_ID,
                  siteId: SITE_ID,
                  faceLabel: 'A',
                  bookable: true,
                  width: 8,
                  height: 3,
                  units: 'm',
                },
              ],
            }),
          }),
        };
      }
      if (entity === BillboardSiteEntity) {
        return {
          createQueryBuilder: () => ({
            where: () => ({
              getMany: async () => [
                {
                  id: SITE_ID,
                  organizationId: PARTNER_ORG,
                  code: 'LOS-IKD-001',
                  name: 'Ikorodu Road Maryland Gantry',
                  format: 'static',
                  country: 'NG',
                  city: 'Lagos',
                  status: 'listed',
                },
              ],
            }),
          }),
        };
      }
      if (entity === RateCardEntity) {
        return {
          createQueryBuilder: () => ({
            where: () => ({
              getMany: async () => [
                {
                  id: '88888888-0000-4000-8000-000000000001',
                  siteId: SITE_ID,
                  faceId: null,
                  currency: 'NGN',
                  rates: { perDay: 60000, perWeek: 400000, perMonth: 1500000 },
                  minBookingDays: 7,
                  effectiveFrom: new Date('2025-01-01T00:00:00Z'),
                  effectiveTo: null,
                },
              ],
            }),
          }),
        };
      }
      if (entity === BookingEntity) {
        return {
          findOne: async () => (bookingRecord ? { ...bookingRecord } : null),
          create: (v: Record<string, unknown>) => ({ id: BOOKING_ID, ...v }),
          save: async (v: Record<string, unknown>) => {
            savedBookings.push({ ...v });
            return v;
          },
        };
      }
      if (entity === QuoteEntity) {
        return {
          findOne: async () => (quoteRecord ? { ...quoteRecord } : null),
          create: (v: Record<string, unknown>) => ({
            id: 'eeeeeeee-0000-4000-8000-000000000001',
            ...v,
          }),
          save: async (v: Record<string, unknown>) => {
            savedQuotes.push({ ...v });
            return v;
          },
        };
      }
      if (entity === CampaignEntity) {
        return {
          create: (v: Record<string, unknown>) => ({ id: CAMPAIGN_ID, ...v }),
          save: async (v: Record<string, unknown>) => v,
        };
      }
      if (entity === CampaignItemEntity) {
        return {
          create: (v: Record<string, unknown>) => ({ id: ITEM_ID, ...v }),
          save: async (v: Record<string, unknown>) => v,
        };
      }
      if (entity === AuditLogEntity) {
        return {
          create: (v: Record<string, unknown>) => v,
          save: async (v: Record<string, unknown>) => {
            savedAudit.push(v);
            return v;
          },
        };
      }
      throw new Error(`Unexpected entity requested in test: ${String(entity)}`);
    },
  };

  const db = {
    transaction: async <T>(fn: (m: unknown) => Promise<T>) => fn(manager),
  };

  const fx = new ExchangeRatesService();
  fx.getSnapshotOrFallback = async () => ({
    source: 'Test FX',
    asOf: '2026-12-02T00:00:00Z',
    rates: { USD: 1, NGN: 1550, GHS: 15.5, XAF: 605, XOF: 605, EUR: 0.92 },
    indicative: true as const,
  });

  const service = new BookingService(
    db as never,
    new CapabilityResolverService(),
    fx,
  );

  return { service, savedAudit, savedBookings, savedQuotes, executedQueries };
}

test('createCampaignFromPlan rejects overlapping held/confirmed booking with ConflictException', async () => {
  const { service, executedQueries } = makeHarness({
    actorOrgType: 'agency',
    overlapRows: [
      { id: 'conflict-1', status: 'confirmed', startDate: '2026-12-10', endDate: '2026-12-20' },
    ],
  });

  await assert.rejects(
    () =>
      service.createCampaignFromPlan(
        { userId: AGENCY_USER, organizationId: AGENCY_ORG },
        {
          name: 'Overlap Test',
          currency: 'NGN',
          flightStart: '2026-12-03',
          flightEnd: '2026-12-31',
          items: [{ faceId: FACE_ID }],
        },
      ),
    (err: unknown) =>
      err instanceof ConflictException && err.message.includes('already confirmed'),
  );
  assert.ok(
    executedQueries.some((q) => q.sql.includes('FOR UPDATE')),
    'must lock target faces with FOR UPDATE before checking overlaps',
  );
});

test('createCampaignFromPlan rejects face blackout overlap with ConflictException', async () => {
  const { service } = makeHarness({
    actorOrgType: 'agency',
    blackoutRows: [
      { id: 'blk-1', reason: 'Planned maintenance', startDate: '2026-12-12', endDate: '2026-12-15' },
    ],
  });

  await assert.rejects(
    () =>
      service.createCampaignFromPlan(
        { userId: AGENCY_USER, organizationId: AGENCY_ORG },
        {
          name: 'Blackout Test',
          currency: 'NGN',
          flightStart: '2026-12-03',
          flightEnd: '2026-12-31',
          items: [{ faceId: FACE_ID }],
        },
      ),
    (err: unknown) =>
      err instanceof ConflictException && err.message.includes('Planned maintenance'),
  );
});

test('grantHold blocks a different media partner from approving another partner face', async () => {
  const { service } = makeHarness({
    actorOrgType: 'media_partner',
    actorOrgId: OTHER_PARTNER_ORG,
    ownershipPartnerOrgId: PARTNER_ORG,
  });

  await assert.rejects(
    () =>
      service.grantHold(
        { userId: PARTNER_USER, organizationId: OTHER_PARTNER_ORG },
        BOOKING_ID,
        { holdHours: 48 },
      ),
    ForbiddenException,
  );
});

test('grantHold sets hold expiry, updates counterRate, syncs draft quote, and writes audit log', async () => {
  const { service, savedBookings, savedQuotes, savedAudit } = makeHarness({
    actorOrgType: 'media_partner',
  });

  const result = await service.grantHold(
    { userId: PARTNER_USER, organizationId: PARTNER_ORG },
    BOOKING_ID,
    { holdHours: 72, counterRate: 1750000, notes: 'Prime December corridor adjustment' },
  );

  assert.equal(result.status, 'held');
  assert.equal(savedBookings.length, 1);
  assert.equal(savedBookings[0].rate, 1750000);
  assert.ok(savedBookings[0].holdExpiresAt instanceof Date);
  assert.equal(savedQuotes.length, 1);
  assert.equal(savedQuotes[0].subtotal, 1750000);
  assert.equal(savedQuotes[0].status, 'draft');
  assert.equal(savedAudit.length, 1);
  assert.equal(savedAudit[0].action, 'booking.held');
});

test('agency cannot confirm a requested booking until partner grants a hold', async () => {
  const { service } = makeHarness({
    actorOrgType: 'agency',
    existingBooking: {
      id: BOOKING_ID,
      campaignItemId: ITEM_ID,
      faceId: FACE_ID,
      startDate: '2026-12-03',
      endDate: '2026-12-31',
      status: 'requested',
      rate: 1680000,
      currency: 'NGN',
    },
  });

  await assert.rejects(
    () => service.confirmBooking({ userId: AGENCY_USER, organizationId: AGENCY_ORG }, BOOKING_ID, {}),
    BadRequestException,
  );
});

test('agency can confirm an active partner-granted hold, issuing the quote and writing audit log', async () => {
  const { service, savedBookings, savedQuotes, savedAudit } = makeHarness({
    actorOrgType: 'agency',
    existingBooking: {
      id: BOOKING_ID,
      campaignItemId: ITEM_ID,
      faceId: FACE_ID,
      startDate: '2027-01-10',
      endDate: '2027-02-07',
      status: 'held',
      holdExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      rate: 1680000,
      currency: 'NGN',
      fxRateRef: 1550,
    },
  });

  const result = await service.confirmBooking(
    { userId: AGENCY_USER, organizationId: AGENCY_ORG },
    BOOKING_ID,
    {},
  );

  assert.equal(result.status, 'confirmed');
  assert.equal(savedBookings[0].holdExpiresAt, undefined);
  assert.equal(savedQuotes.length, 1);
  assert.equal(savedQuotes[0].status, 'issued');
  assert.equal(savedQuotes[0].subtotal, 1680000);
  assert.equal(savedAudit.length, 1);
  assert.equal(savedAudit[0].action, 'booking.confirmed');
});

test('cancelBooking requires a reason, voids linked quote, and writes audit log', async () => {
  const { service, savedBookings, savedAudit, executedQueries } = makeHarness({
    actorOrgType: 'agency',
  });

  await assert.rejects(
    () =>
      service.cancelBooking(
        { userId: AGENCY_USER, organizationId: AGENCY_ORG },
        BOOKING_ID,
        { reason: '  ' },
      ),
    BadRequestException,
  );

  const cancelled = await service.cancelBooking(
    { userId: AGENCY_USER, organizationId: AGENCY_ORG },
    BOOKING_ID,
    { reason: 'Client shifted Q4 launch to January' },
  );

  assert.equal(cancelled.status, 'cancelled');
  assert.equal(savedBookings[0].cancelledReason, 'Client shifted Q4 launch to January');
  assert.ok(
    executedQueries.some((q) => q.sql.includes("UPDATE quotes SET status = 'void'")),
    'cancelling must void draft or issued quotes',
  );
  assert.equal(savedAudit[0].action, 'booking.cancelled');
});

test('cancelling a confirmed booking strictly requires BOOKING_CANCEL capability', async () => {
  const { service } = makeHarness({
    actorOrgType: 'agency',
    actorRole: 'planner_admin',
    existingBooking: {
      id: BOOKING_ID,
      campaignItemId: ITEM_ID,
      faceId: FACE_ID,
      startDate: '2027-01-10',
      endDate: '2027-02-07',
      status: 'confirmed',
      rate: 1680000,
      currency: 'NGN',
    },
  });

  await assert.rejects(
    () =>
      service.cancelBooking(
        { userId: AGENCY_USER, organizationId: AGENCY_ORG },
        BOOKING_ID,
        { reason: 'Trying to cancel confirmed without BOOKING_CANCEL' },
      ),
    ForbiddenException,
  );
});
