import { DataSource } from 'typeorm';
import { BookingEntity } from '../common/entities/booking.entity';
import { CampaignEntity } from '../common/entities/campaign.entity';
import { CampaignItemEntity } from '../common/entities/campaign-item.entity';
import { CreativeEntity } from '../common/entities/creative.entity';
import { QuoteEntity } from '../common/entities/quote.entity';
import { IDS } from './seed-ids';

const FACE_IKORODU_A = '66666666-0000-4000-8000-000000000001';
const FACE_LEKKI_A = '66666666-0000-4000-8000-000000000003';
const FACE_IKEJA_A = '66666666-0000-4000-8000-000000000006';

/**
 * Sample Slice 1 commercial workflow seed:
 * - 1 Unilever West Africa campaign owned by mediaReach OMD Lagos
 * - 3 bookings across Accra Outdoor Media's core Lagos sites showcasing all 3 active states:
 *   confirmed (+ issued quote), held (48h hold), and requested (awaiting partner action)
 * - 2 creative artwork assignments bound to campaign faces
 */
export async function seedBookings(ds: DataSource): Promise<void> {
  const campaignRepo = ds.getRepository(CampaignEntity);
  const itemRepo = ds.getRepository(CampaignItemEntity);
  const bookingRepo = ds.getRepository(BookingEntity);
  const quoteRepo = ds.getRepository(QuoteEntity);
  const creativeRepo = ds.getRepository(CreativeEntity);

  const flightStart = '2026-12-03';
  const flightEnd = '2026-12-31';
  const holdExpiry = new Date(Date.now() + 48 * 60 * 60 * 1000);

  await campaignRepo.save(
    campaignRepo.create({
      id: IDS.campaign.unileverLagosQ4,
      organizationId: IDS.org.mediareach,
      clientOrgId: IDS.org.unilever,
      name: 'Unilever OMO Lagos Q4 Burst (Sample)',
      objective: 'both',
      currency: 'NGN',
      totalBudget: 4920000,
      flightStart: new Date(`${flightStart}T00:00:00Z`),
      flightEnd: new Date(`${flightEnd}T00:00:00Z`),
      targetAudience: 'Urban commuters & household buyers 18-45',
      status: 'booking',
    }),
  );

  const items = [
    {
      id: IDS.campaignItem.unileverIkorodu,
      bookingId: IDS.booking.unileverIkorodu,
      quoteId: IDS.quote.unileverIkorodu,
      faceId: FACE_IKORODU_A,
      siteCode: 'LOS-IKD-001',
      siteName: 'Ikorodu Road Maryland Gantry',
      rate: 1680000,
      status: 'confirmed',
      quoteStatus: 'issued',
      holdExpiresAt: undefined,
    },
    {
      id: IDS.campaignItem.unileverLekki,
      bookingId: IDS.booking.unileverLekki,
      quoteId: IDS.quote.unileverLekki,
      faceId: FACE_LEKKI_A,
      siteCode: 'LOS-LEK-002',
      siteName: 'Lekki-Epe Expressway Toll Digital LED',
      rate: 1960000,
      status: 'held',
      quoteStatus: 'draft',
      holdExpiresAt: holdExpiry,
    },
    {
      id: IDS.campaignItem.unileverIkeja,
      bookingId: IDS.booking.unileverIkeja,
      quoteId: IDS.quote.unileverIkeja,
      faceId: FACE_IKEJA_A,
      siteCode: 'LOS-IKJ-004',
      siteName: 'Ikeja Allen Avenue Unipole',
      rate: 1280000,
      status: 'requested',
      quoteStatus: 'draft',
      holdExpiresAt: undefined,
    },
  ];

  for (const row of items) {
    await itemRepo.save(
      itemRepo.create({
        id: row.id,
        campaignId: IDS.campaign.unileverLagosQ4,
        faceId: row.faceId,
        startDate: flightStart,
        endDate: flightEnd,
        rate: row.rate,
        currency: 'NGN',
        status: row.status,
      }),
    );

    await bookingRepo.save(
      bookingRepo.create({
        id: row.bookingId,
        campaignItemId: row.id,
        faceId: row.faceId,
        startDate: flightStart,
        endDate: flightEnd,
        status: row.status,
        holdExpiresAt: row.holdExpiresAt,
        rate: row.rate,
        currency: 'NGN',
        fxRateRef: 1550,
      }),
    );

    const taxes = Math.round(row.rate * 0.075);
    const rackSubtotal = Math.round(row.rate / 0.82); // Seeded OMG WeCA 18% negotiated discount off Rack Rate
    const rackTaxes = Math.round(rackSubtotal * 0.075);
    const negotiatedSavings = Math.max(0, rackSubtotal - row.rate);
    await quoteRepo.save(
      quoteRepo.create({
        id: row.quoteId,
        campaignId: IDS.campaign.unileverLagosQ4,
        bookingId: row.bookingId,
        currency: 'NGN',
        subtotal: row.rate,
        taxes,
        total: row.rate + taxes,
        rackSubtotal,
        rackTaxes,
        rackTotal: rackSubtotal + rackTaxes,
        negotiatedSavings,
        discountPct: 18,
        rateTier: 'agency_negotiated',
        fxRateRef: 1550,
        status: row.quoteStatus,
        lineItems: {
          faceId: row.faceId,
          faceLabel: 'A',
          siteCode: row.siteCode,
          siteName: row.siteName,
          startDate: flightStart,
          endDate: flightEnd,
          days: 28,
          amount: row.rate,
          currency: 'NGN',
          vatRate: 0.075,
          fxRate: 1550,
          fxSource: 'Sample seed FX reference',
          fxAsOf: '2026-12-01T00:00:00Z',
          holdRequestedHours: 48,
        },
      }),
    );
  }

  await creativeRepo.save([
    creativeRepo.create({
      id: IDS.creative.unileverIkoroduPrint,
      campaignId: IDS.campaign.unileverLagosQ4,
      faceId: FACE_IKORODU_A,
      name: 'OMO_Q4_8x3m_Maryland_Print_v2.pdf',
      fileRef: 'sample/creatives/omo-q4-maryland-8x3m-v2.pdf',
      dimensions: '8×3m',
      status: 'approved',
    }),
    creativeRepo.create({
      id: IDS.creative.unileverLekkiLed,
      campaignId: IDS.campaign.unileverLagosQ4,
      faceId: FACE_LEKKI_A,
      name: 'OMO_Q4_Lekki_LED_1280x426_10s.mp4',
      fileRef: 'sample/creatives/omo-q4-lekki-led-10s.mp4',
      dimensions: '1280×426',
      status: 'uploaded',
    }),
  ]);

  console.log('  bookings: 1 sample campaign, 3 bookings (confirmed/held/requested), 3 quotes, 2 creatives');
}
