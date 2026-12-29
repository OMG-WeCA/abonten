import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  formatCompassFacing,
  resolveBillingDuration,
} from './plan-commercial';
import { PlanVersionsService } from './plan-versions.service';
import {
  AuditLogEntity,
  BookingEntity,
  CampaignEntity,
  NotificationEntity,
  OrganizationEntity,
  PlanVersionEntity,
} from '../common/entities';

describe('Step 3: schedule formatting (#1059) and PlanVersionsService (#1029, #1050, #1058)', () => {
  it('converts orientation degrees to human compass facing and bills Jan 1–31 static flights as 1 month (#1059)', () => {
    assert.equal(formatCompassFacing(0), 'N');
    assert.equal(formatCompassFacing(135), 'SE');
    assert.equal(formatCompassFacing(135, 'Inbound to VI'), 'SE · Inbound to VI');
    assert.equal(formatCompassFacing(270), 'W');
    assert.equal(formatCompassFacing(null), null);

    const janStatic = resolveBillingDuration('2027-01-01', '2027-02-01', 'static');
    assert.deepEqual(janStatic, { billingUnit: 'month', billingQuantity: 1, flightDays: 31 });

    const twoMonthStatic = resolveBillingDuration('2027-01-01', '2027-03-01', 'static');
    assert.deepEqual(twoMonthStatic, { billingUnit: 'month', billingQuantity: 2, flightDays: 59 });

    const digital4w = resolveBillingDuration('2027-01-01', '2027-01-29', 'digital_led');
    assert.deepEqual(digital4w, { billingUnit: 'week', billingQuantity: 4, flightDays: 28 });
  });

  it('locks immutable v1/v2 snapshots, hides private buy terms from client_admin, and confirms exact approved v2 lines', async () => {
    const AGENCY_ORG = '00000000-0000-4000-8000-000000000001';
    const CLIENT_ORG = '00000000-0000-4000-8000-000000000002';
    const CAMPAIGN_ID = '00000000-0000-4000-8000-000000000010';
    const AISHA_ID = '00000000-0000-4000-8000-000000000101';
    const EMEKA_ID = '00000000-0000-4000-8000-000000000102';
    const TUNDE_ID = '00000000-0000-4000-8000-000000000201';
    const VIEWER_ID = '00000000-0000-4000-8000-000000000202';
    const SITE_ID = '00000000-0000-4000-8000-000000000301';
    const FACE_ID = '00000000-0000-4000-8000-000000000401';
    const BOOKING_ID = '00000000-0000-4000-8000-000000000501';

    const futureExpiry = new Date(Date.now() + 72 * 3_600_000);
    const campaign: CampaignEntity = {
      id: CAMPAIGN_ID,
      organizationId: AGENCY_ORG,
      clientOrgId: CLIENT_ORG,
      name: 'Unilever Lagos Q1',
      currency: 'NGN',
      totalBudget: 20_000_000,
      flightStart: new Date('2027-01-01T00:00:00Z'),
      flightEnd: new Date('2027-02-01T00:00:00Z'),
      status: 'booking',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const versions: PlanVersionEntity[] = [];
    const notifications: NotificationEntity[] = [];
    const audits: AuditLogEntity[] = [];
    const confirmedBookings: string[] = [];

    const liveRows = [
      {
        bookingId: BOOKING_ID,
        campaignItemId: '00000000-0000-4000-8000-000000000601',
        siteId: SITE_ID,
        faceId: FACE_ID,
        siteCode: 'LAG-001',
        siteName: 'Ikeja City Mall Approach',
        faceLabel: 'A',
        vendorName: 'Lagos Metro Boards Ltd',
        market: 'Ikeja',
        country: 'NG',
        format: 'static',
        orientationDeg: 135,
        illuminationType: 'backlit',
        width: 12,
        height: 4,
        units: 'm',
        latitude: 6.614,
        longitude: 3.358,
        startDate: '2027-01-01',
        endDate: '2027-02-01',
        status: 'held',
        holdExpiresAt: futureExpiry,
        rate: 2_417_891, // private agency buy rate
        rackRate: 3_500_000,
        currency: 'NGN',
      },
    ];

    const fakeManager = {
      getRepository(entity: unknown) {
        if (entity === CampaignEntity) {
          return {
            findOne: async ({ where }: { where: Record<string, unknown> }) =>
              where.id === campaign.id &&
              (!where.organizationId || where.organizationId === campaign.organizationId)
                ? campaign
                : null,
            find: async () => [campaign],
            update: async (_w: unknown, patch: Partial<CampaignEntity>) => {
              Object.assign(campaign, patch);
            },
          };
        }
        if (entity === OrganizationEntity) {
          return {
            findOne: async ({ where }: { where: { id: string } }) =>
              where.id === AGENCY_ORG
                ? { id: AGENCY_ORG, name: 'mediaReach OMD Lagos', type: 'agency' }
                : where.id === CLIENT_ORG
                  ? { id: CLIENT_ORG, name: 'Unilever West Africa', type: 'brand' }
                  : null,
          };
        }
        if (entity === PlanVersionEntity) {
          return {
            find: async ({ where }: { where: Record<string, unknown> }) =>
              versions
                .filter(
                  (v) =>
                    (!where.campaignId || v.campaignId === where.campaignId) &&
                    (!where.agencyOrgId || v.agencyOrgId === where.agencyOrgId),
                )
                .sort((a, b) => b.versionNumber - a.versionNumber),
            findOne: async ({ where }: { where: Record<string, unknown> }) =>
              versions.find(
                (v) =>
                  v.id === where.id &&
                  (!where.agencyOrgId || v.agencyOrgId === where.agencyOrgId) &&
                  (!where.clientOrgId || v.clientOrgId === where.clientOrgId),
              ) ?? null,
            create: (data: Partial<PlanVersionEntity>) => ({
              id: `00000000-0000-4000-8000-00000000090${versions.length + 1}`,
              createdAt: new Date(),
              updatedAt: new Date(),
              ...data,
            }),
            save: async (rec: PlanVersionEntity) => {
              const idx = versions.findIndex((v) => v.id === rec.id);
              if (idx >= 0) versions[idx] = rec;
              else versions.push(rec);
              return rec;
            },
            update: async (where: { id: string }, patch: Partial<PlanVersionEntity>) => {
              const found = versions.find((v) => v.id === where.id);
              if (found) Object.assign(found, patch);
            },
          };
        }
        if (entity === NotificationEntity) {
          return {
            create: (data: Partial<NotificationEntity>) => data as NotificationEntity,
            save: async (rec: NotificationEntity) => {
              notifications.push(rec);
              return rec;
            },
          };
        }
        if (entity === AuditLogEntity) {
          return {
            create: (data: Partial<AuditLogEntity>) => data as AuditLogEntity,
            save: async (rec: AuditLogEntity) => {
              audits.push(rec);
              return rec;
            },
          };
        }
        if (entity === BookingEntity) {
          return {
            update: async () => undefined,
          };
        }
        throw new Error(`Unexpected repo ${String(entity)}`);
      },
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM campaign_items ci')) {
          return liveRows;
        }
        if (sql.includes('FROM memberships') && sql.includes('client_admin')) {
          return [{ userId: TUNDE_ID }];
        }
        if (sql.includes('FROM memberships') && sql.includes('LIMIT 1')) {
          const userId = params?.[1];
          return userId === TUNDE_ID ? [{ role: 'client_admin' }] : [{ role: 'client_viewer' }];
        }
        if (sql.includes('FROM memberships')) {
          return [{ userId: AISHA_ID }, { userId: EMEKA_ID }];
        }
        return [];
      },
    };

    const fakeDb = {
      transaction: async <T>(fn: (m: unknown) => Promise<T>) => fn(fakeManager),
    };
    const fakeBookingService = {
      expireStaleHolds: async () => [],
      confirmBooking: async (_actor: unknown, bookingId: string) => {
        confirmedBookings.push(bookingId);
        return { id: bookingId, status: 'confirmed' };
      },
    };

    const service = new PlanVersionsService(
      fakeDb as never,
      fakeBookingService as never,
    );

    // 1. Aisha locks v1 with principal_margin + distinct buy rate + internalNote
    const v1 = await service.lockPlanVersion(
      { userId: AISHA_ID, organizationId: AGENCY_ORG },
      CAMPAIGN_ID,
      {
        countryCode: 'NG',
        commercial: {
          version: 1,
          clientOrgId: CLIENT_ORG,
          clientName: 'Unilever West Africa',
          campaignName: 'Unilever Lagos Q1',
          budgetBasis: 'media_and_production',
          commercialModel: 'principal_margin',
          agencyFeePct: 15, // forced to 0 under principal_margin
          vatPct: 7.5,
          arconVettingFee: 300_000,
          permitDefaultMode: 'included',
          lineOverrides: [
            {
              faceId: FACE_ID,
              clientMediaTotal: 3_150_000,
              productionCost: 200_000,
              internalNote: 'secret 60-day vendor rebate',
              clientNote: 'Prime inbound approach near Ikeja City Mall',
            },
          ],
        },
      },
    );
    assert.equal(v1.versionNumber, 1);
    assert.equal(v1.status, 'locked');

    // 2. Emeka (teammate in same agency org, #1050) locks v2 -> v1 becomes superseded
    const v2 = await service.lockPlanVersion(
      { userId: EMEKA_ID, organizationId: AGENCY_ORG },
      CAMPAIGN_ID,
      {
        countryCode: 'NG',
        commercial: {
          version: 1,
          clientOrgId: CLIENT_ORG,
          clientName: 'Unilever West Africa',
          campaignName: 'Unilever Lagos Q1',
          budgetBasis: 'media_and_production',
          commercialModel: 'principal_margin',
          agencyFeePct: 15,
          vatPct: 7.5,
          arconVettingFee: 300_000,
          permitDefaultMode: 'included',
          lineOverrides: [
            {
              faceId: FACE_ID,
              clientMediaTotal: 3_100_000,
              productionCost: 200_000,
              internalNote: 'secret 60-day vendor rebate',
              clientNote: 'Prime inbound approach near Ikeja City Mall',
            },
          ],
        },
        draftContext: {
          modelControls: {
            version: 1,
            radiusKm: 8,
            daypart: 'weekday_evening',
            sampling: { mode: 'recommended' },
            target: {
              sex: 'female',
              ageBands: ['25_29', '30_34', '35_39', '40_44'],
              sec: { groups: ['A', 'B', 'C1'] },
            },
            digitalAllocations: [{ faceId: FACE_ID, advertiserSpotsPerLoop: 2 }],
          },
          audiencePlan: {
            objective: 'reach',
            targetAudience: 'ABC1 Adults 25–44',
            minimumOpportunities: '3',
          },
        },
      },
    );
    assert.equal(v2.versionNumber, 2);
    assert.equal(versions.find((v) => v.id === v1.id)?.status, 'superseded');

    // #1106, #1108, #1115: getCampaignPlanStatus returns latestCommercialConfig & latestDraftContext
    // from v2 so teammates hydrate exact campaign terms, target demographics, corridor & LED spots
    const hydratedStatus = await service.getCampaignPlanStatus(
      { userId: EMEKA_ID, organizationId: AGENCY_ORG },
      CAMPAIGN_ID,
    );
    assert.equal(hydratedStatus.latestCommercialConfig?.commercialModel, 'principal_margin');
    assert.equal(hydratedStatus.latestCommercialConfig?.arconVettingFee, 300_000);
    assert.equal(hydratedStatus.latestCommercialConfig?.lineOverrides?.[0]?.clientMediaTotal, 3_100_000);
    assert.equal(hydratedStatus.latestCommercialConfig?.lineOverrides?.[0]?.productionCost, 200_000);
    assert.deepEqual(hydratedStatus.latestDraftContext?.modelControls?.target?.ageBands, [
      '25_29',
      '30_34',
      '35_39',
      '40_44',
    ]);
    assert.equal(
      hydratedStatus.latestDraftContext?.modelControls?.digitalAllocations?.[0]?.advertiserSpotsPerLoop,
      2,
    );

    // 3. Emeka sends v2 to Unilever -> notifies tunde with hold deadline
    const sentV2 = await service.sendVersionToClient(
      { userId: EMEKA_ID, organizationId: AGENCY_ORG },
      v2.id,
    );
    assert.equal(sentV2.status, 'sent');
    assert.equal(notifications.some((n) => n.userId === TUNDE_ID && n.body.includes('Approve by')), true);

    // 4. Client approval read strictly omits private agency buy rate, margin, and internalNote (#1037, #1048)
    const clientView = await service.getClientApproval(
      { userId: TUNDE_ID, organizationId: CLIENT_ORG },
      v2.id,
    );
    const json = JSON.stringify(clientView);
    assert.equal(json.includes('2417891'), false);
    assert.equal(json.includes('secret 60-day vendor rebate'), false);
    assert.equal(json.includes('agencyBuy'), false);
    assert.equal(json.includes('agencyMargin'), false);
    assert.equal(clientView.commercial.lines[0].vendorName, 'Lagos Metro Boards Ltd');
    assert.equal(clientView.commercial.lines[0].facing, 'SE');
    assert.equal(clientView.commercial.lines[0].billingUnit, 'month');
    assert.equal(clientView.commercial.lines[0].billingQuantity, 1);
    assert.equal(clientView.commercial.lines[0].clientNote, 'Prime inbound approach near Ikeja City Mall');

    // 5. client_viewer cannot approve; cannot confirm before approval; tunde (client_admin) approves v2
    await assert.rejects(
      () =>
        service.approveClientVersion(
          { userId: VIEWER_ID, organizationId: CLIENT_ORG },
          v2.id,
        ),
      ForbiddenException,
    );
    await assert.rejects(
      () =>
        service.confirmApprovedVersion(
          { userId: EMEKA_ID, organizationId: AGENCY_ORG },
          v2.id,
        ),
      ConflictException,
    );

    const approved = await service.approveClientVersion(
      { userId: TUNDE_ID, organizationId: CLIENT_ORG },
      v2.id,
      'PO-UNI-2027-01',
    );
    assert.equal(approved.status, 'approved');
    assert.equal(approved.approvalNote, 'PO-UNI-2027-01');

    // 6. Emeka confirms exact approved v2 lines -> calls BookingService.confirmBooking for exact booking
    // First verify rate drift after approval is rejected (#1069)
    const originalRate = liveRows[0].rate;
    liveRows[0].rate = originalRate + 100_000;
    await assert.rejects(
      () =>
        service.confirmApprovedVersion(
          { userId: EMEKA_ID, organizationId: AGENCY_ORG },
          v2.id,
        ),
      ConflictException,
    );
    liveRows[0].rate = originalRate;

    const confirmed = await service.confirmApprovedVersion(
      { userId: EMEKA_ID, organizationId: AGENCY_ORG },
      v2.id,
    );
    assert.equal(confirmed.status, 'confirmed');
    assert.deepEqual(confirmedBookings, [BOOKING_ID]);
    assert.equal(campaign.status, 'booked');
    assert.equal(audits.some((a) => a.action === 'plan.version_confirmed'), true);
  });

  it('requires media partner approval for hold extensions — agency cannot self-extend (#1068)', async () => {
    const AGENCY_ORG = '00000000-0000-4000-8000-000000000001';
    const PARTNER_ORG = '00000000-0000-4000-8000-000000000003';
    const OTHER_PARTNER_ORG = '00000000-0000-4000-8000-000000000004';
    const CAMPAIGN_ID = '00000000-0000-4000-8000-000000000020';
    const BOOKING_ID = '00000000-0000-4000-8000-000000000502';
    const AMA_ID = '00000000-0000-4000-8000-000000000301';
    const AISHA_ID = '00000000-0000-4000-8000-000000000101';

    const originalExpiry = new Date(Date.now() + 24 * 3_600_000);
    const booking: BookingEntity = {
      id: BOOKING_ID,
      campaignItemId: '00000000-0000-4000-8000-000000000602',
      faceId: '00000000-0000-4000-8000-000000000402',
      startDate: '2027-01-01',
      endDate: '2027-02-01',
      status: 'held',
      holdExpiresAt: originalExpiry,
      rate: 2_000_000,
      currency: 'NGN',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const notifications: NotificationEntity[] = [];
    const audits: AuditLogEntity[] = [];

    const fakeManager = {
      getRepository(entity: unknown) {
        if (entity === CampaignEntity) {
          return {
            findOne: async () => ({
              id: CAMPAIGN_ID,
              organizationId: AGENCY_ORG,
              name: 'Accra Launch',
              currency: 'GHS',
              status: 'booking',
            }),
          };
        }
        if (entity === BookingEntity) {
          return {
            findOne: async () => booking,
            save: async (rec: BookingEntity) => Object.assign(booking, rec),
            update: async (_w: unknown, patch: Partial<BookingEntity>) => {
              Object.assign(booking, patch);
            },
          };
        }
        if (entity === OrganizationEntity) {
          return { findOne: async () => ({ id: AGENCY_ORG, name: 'mediaReach OMD' }) };
        }
        if (entity === PlanVersionEntity) {
          return { find: async () => [] };
        }
        if (entity === NotificationEntity) {
          return {
            create: (d: Partial<NotificationEntity>) => d as NotificationEntity,
            save: async (rec: NotificationEntity) => {
              notifications.push(rec);
              return rec;
            },
          };
        }
        if (entity === AuditLogEntity) {
          return {
            create: (d: Partial<AuditLogEntity>) => d as AuditLogEntity,
            save: async (rec: AuditLogEntity) => {
              audits.push(rec);
              return rec;
            },
          };
        }
        throw new Error(`Unexpected repo ${String(entity)}`);
      },
      query: async (sql: string) => {
        if (sql.includes('FROM campaign_items ci')) {
          return [
            {
              bookingId: BOOKING_ID,
              campaignItemId: booking.campaignItemId,
              siteId: '00000000-0000-4000-8000-000000000302',
              faceId: booking.faceId,
              siteCode: 'ACC-01',
              siteName: 'Airport Bypass Unipole',
              faceLabel: 'A',
              vendorName: 'Accra Outdoor Media',
              market: 'Accra',
              country: 'GH',
              format: 'static',
              orientationDeg: 90,
              illuminationType: 'backlit',
              width: 12,
              height: 4,
              units: 'm',
              latitude: 5.6,
              longitude: -0.18,
              startDate: '2027-01-01',
              endDate: '2027-02-01',
              status: booking.status,
              holdExpiresAt: booking.holdExpiresAt,
              rate: 2_000_000,
              rackRate: 2_000_000,
              currency: 'GHS',
            },
          ];
        }
        if (sql.includes('FROM bookings b') && sql.includes('memberships m')) {
          return [
            {
              bookingId: BOOKING_ID,
              partnerOrgId: PARTNER_ORG,
              siteName: 'Airport Bypass Unipole',
              userId: AMA_ID,
            },
          ];
        }
        if (sql.includes('AS "partnerOrgId"')) {
          return [
            {
              partnerOrgId: PARTNER_ORG,
              agencyOrgId: AGENCY_ORG,
              campaignId: CAMPAIGN_ID,
              siteName: 'Airport Bypass Unipole',
            },
          ];
        }
        if (sql.includes('FROM memberships')) {
          return [{ userId: AISHA_ID }];
        }
        return [];
      },
    };

    const service = new PlanVersionsService(
      { transaction: async <T>(fn: (m: unknown) => Promise<T>) => fn(fakeManager) } as never,
      { expireStaleHolds: async () => [] } as never,
    );

    // 1. Agency requests extension -> holdExpiresAt MUST NOT change, pendingExtensionHours stored, partner ama@ notified
    await service.extendCampaignHolds(
      { userId: AISHA_ID, organizationId: AGENCY_ORG },
      CAMPAIGN_ID,
      168,
    );
    assert.equal(booking.holdExpiresAt?.getTime(), originalExpiry.getTime());
    assert.equal(booking.pendingExtensionHours, 168);
    assert.equal(
      notifications.some(
        (n) => n.userId === AMA_ID && n.eventType === 'booking.hold_extension_requested',
      ),
      true,
    );

    // 2. Different partner org cannot answer
    await assert.rejects(
      () =>
        service.respondToHoldExtension(
          { userId: AMA_ID, organizationId: OTHER_PARTNER_ORG },
          BOOKING_ID,
          'accept',
          168,
        ),
      ForbiddenException,
    );

    // 3. Accra Outdoor Media (ama@) declines -> holdExpiresAt stays unchanged, pending request cleared, agency notified
    const declined = await service.respondToHoldExtension(
      { userId: AMA_ID, organizationId: PARTNER_ORG },
      BOOKING_ID,
      'decline',
      168,
      'Another buyer queued',
    );
    assert.equal(declined.decision, 'decline');
    assert.equal(booking.holdExpiresAt?.getTime(), originalExpiry.getTime());
    assert.equal(booking.pendingExtensionHours, null);
    assert.equal(
      notifications.some(
        (n) => n.userId === AISHA_ID && n.eventType === 'booking.hold_extension_declined',
      ),
      true,
    );

    // 4. Cannot accept after pending request was cleared (must have an active pending request, #1075)
    await assert.rejects(
      () =>
        service.respondToHoldExtension(
          { userId: AMA_ID, organizationId: PARTNER_ORG },
          BOOKING_ID,
          'accept',
          168,
        ),
    );

    // 5. Agency requests again; if booking lapses/cancels first, partner accept MUST BE REFUSED (never revives dead booking, #1075)
    await service.extendCampaignHolds(
      { userId: AISHA_ID, organizationId: AGENCY_ORG },
      CAMPAIGN_ID,
      168,
    );
    booking.status = 'cancelled';
    await assert.rejects(
      () =>
        service.respondToHoldExtension(
          { userId: AMA_ID, organizationId: PARTNER_ORG },
          BOOKING_ID,
          'accept',
          168,
        ),
      ConflictException,
    );

    // 6. On a live held booking with pending request and zero conflicts, partner accepts -> holdExpiresAt moves forward
    booking.status = 'held';
    const accepted = await service.respondToHoldExtension(
      { userId: AMA_ID, organizationId: PARTNER_ORG },
      BOOKING_ID,
      'accept',
      168,
    );
    assert.equal(accepted.decision, 'accept');
    assert.equal(booking.pendingExtensionHours, null);
    assert.ok((booking.holdExpiresAt?.getTime() ?? 0) > originalExpiry.getTime());
  });
});
