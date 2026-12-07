import { DataSource } from 'typeorm';
import { RateCardEntity } from '../common/entities/rate-card.entity';
import { IDS } from './seed-ids';
import { siteCurrency } from './billboard-sites.seed';

// One rate card per site, currency by country, with day/week/month rates.
const RATE_CARDS = [
  {
    id: IDS.rateCard.ikorodu,
    siteId: IDS.site.ikorodu,
    country: 'Nigeria',
    perDay: 75000,
    perWeek: 450000,
    perMonth: 1500000,
  },
  {
    id: IDS.rateCard.lekkiepe,
    siteId: IDS.site.lekkiepe,
    country: 'Nigeria',
    perDay: 220000,
    perWeek: 1300000,
    perMonth: 4500000,
  },
  {
    id: IDS.rateCard.victoria,
    siteId: IDS.site.victoria,
    country: 'Nigeria',
    perDay: 300000,
    perWeek: 1800000,
    perMonth: 6000000,
  },
  {
    id: IDS.rateCard.ikeja,
    siteId: IDS.site.ikeja,
    country: 'Nigeria',
    perDay: 60000,
    perWeek: 360000,
    perMonth: 1200000,
  },
  {
    id: IDS.rateCard.apapa,
    siteId: IDS.site.apapa,
    country: 'Nigeria',
    perDay: 55000,
    perWeek: 330000,
    perMonth: 1100000,
  },
  {
    id: IDS.rateCard.graphic,
    siteId: IDS.site.graphic,
    country: 'Ghana',
    perDay: 1200,
    perWeek: 7200,
    perMonth: 24000,
  },
  {
    id: IDS.rateCard.spintex,
    siteId: IDS.site.spintex,
    country: 'Ghana',
    perDay: 2000,
    perWeek: 12000,
    perMonth: 40000,
  },
  {
    id: IDS.rateCard.liberation,
    siteId: IDS.site.liberation,
    country: 'Ghana',
    perDay: 900,
    perWeek: 5400,
    perMonth: 18000,
  },
  {
    id: IDS.rateCard.bliberte,
    siteId: IDS.site.bliberte,
    country: 'Cameroon',
    perDay: 75000,
    perWeek: 450000,
    perMonth: 1500000,
  },
  {
    id: IDS.rateCard.akwa,
    siteId: IDS.site.akwa,
    country: 'Cameroon',
    perDay: 180000,
    perWeek: 1080000,
    perMonth: 3600000,
  },
  {
    id: IDS.rateCard.sampleCotonou,
    siteId: IDS.site.sampleCotonou,
    country: 'Benin',
    perDay: 100000,
    perWeek: 600000,
    perMonth: 2000000,
  },
  {
    id: IDS.rateCard.sampleAbidjan,
    siteId: IDS.site.sampleAbidjan,
    country: "Côte d'Ivoire",
    perDay: 200000,
    perWeek: 1200000,
    perMonth: 4000000,
  },
];

const AGENCY_NEGOTIATED_CARDS: Array<{
  id: string;
  siteId: string;
  agencyOrgId: string;
  targetOrgIds: string[];
  country: string;
  perDay: number;
  perWeek: number;
  perMonth: number;
  notes: string;
  negotiationStatus: 'accepted' | 'pending_partner_acceptance';
}> = [
  {
    id: '88888888-0000-4000-8000-000000000101',
    siteId: IDS.site.ikorodu,
    agencyOrgId: IDS.org.mediareach,
    targetOrgIds: [IDS.org.mediareach, IDS.org.unilever],
    country: 'Nigeria',
    perDay: 61500, // 18% off 75,000 rack
    perWeek: 369000,
    perMonth: 1230000,
    notes: 'OMG WeCA 2026 Preferred Volume Rate (-18% off rack)',
    negotiationStatus: 'accepted',
  },
  {
    id: '88888888-0000-4000-8000-000000000102',
    siteId: IDS.site.lekkiepe,
    agencyOrgId: IDS.org.mediareach,
    targetOrgIds: [IDS.org.mediareach, IDS.org.unilever],
    country: 'Nigeria',
    perDay: 180400, // 18% off 220,000 rack
    perWeek: 1066000,
    perMonth: 3690000,
    notes: 'OMG WeCA 2026 Flagship Digital Rate (-18% off rack)',
    negotiationStatus: 'accepted',
  },
  {
    id: '88888888-0000-4000-8000-000000000103',
    siteId: IDS.site.victoria,
    agencyOrgId: IDS.org.mediareach,
    targetOrgIds: [IDS.org.mediareach],
    country: 'Nigeria',
    perDay: 240000, // 20% off 300,000 rack
    perWeek: 1440000,
    perMonth: 4800000,
    notes: 'OMG WeCA 2026 Premium Island Negotiated Rate (-20% off rack)',
    negotiationStatus: 'accepted',
  },
  {
    id: '88888888-0000-4000-8000-000000000104',
    siteId: IDS.site.ikeja,
    agencyOrgId: IDS.org.mediareach,
    targetOrgIds: [IDS.org.mediareach],
    country: 'Nigeria',
    perDay: 50400, // 16% off 60,000 rack
    perWeek: 302400,
    perMonth: 1008000,
    notes: 'OMG WeCA 2026 Mainland Corridor Rate (-16% off rack)',
    negotiationStatus: 'accepted',
  },
  {
    id: '88888888-0000-4000-8000-000000000105',
    siteId: IDS.site.spintex,
    agencyOrgId: IDS.org.mediareach,
    targetOrgIds: [IDS.org.mediareach],
    country: 'Ghana',
    perDay: 1680, // 16% off 2,000 rack
    perWeek: 10080,
    perMonth: 33600,
    notes: 'OMG WeCA 2026 Accra Regional Rate (-16% off rack)',
    negotiationStatus: 'accepted',
  },
  {
    id: '88888888-0000-4000-8000-000000000106',
    siteId: IDS.site.graphic,
    agencyOrgId: IDS.org.mediareach,
    targetOrgIds: [IDS.org.mediareach, IDS.org.unilever],
    country: 'Ghana',
    perDay: 1020, // 15% off 1,200 rack
    perWeek: 6120,
    perMonth: 20400,
    notes: 'OMG WeCA Q1 Accra Corridor Proposal (-15% off rack for mediaReach & Unilever)',
    negotiationStatus: 'pending_partner_acceptance',
  },
  {
    id: '88888888-0000-4000-8000-000000000107',
    siteId: IDS.site.liberation,
    agencyOrgId: IDS.org.mediareach,
    targetOrgIds: [IDS.org.mediareach],
    country: 'Ghana',
    perDay: 792, // 12% off 900 rack
    perWeek: 4752,
    perMonth: 15840,
    notes: 'OMG WeCA Airport Corridor Annual Deal (-12% off rack)',
    negotiationStatus: 'pending_partner_acceptance',
  },
];

const EFFECTIVE_FROM = new Date('2025-01-01T00:00:00Z');
const ACCEPTED_AT = new Date('2025-01-15T10:00:00Z');

export async function seedRateCards(ds: DataSource): Promise<void> {
  const repo = ds.getRepository(RateCardEntity);
  for (const r of RATE_CARDS) {
    await repo.save(
      repo.create({
        id: r.id,
        organizationId: IDS.org.accraOutdoor,
        siteId: r.siteId,
        agencyOrgId: null,
        targetOrgIds: [],
        rateTier: 'rack',
        negotiationStatus: 'accepted',
        proposedByUserId: null,
        proposedByOrgId: null,
        acceptedAt: null,
        acceptedByUserId: null,
        declinedAt: null,
        declineReason: null,
        notes: 'Standard public rack rate',
        currency: siteCurrency(r.country),
        rates: { perDay: r.perDay, perWeek: r.perWeek, perMonth: r.perMonth },
        minBookingDays: r.siteId === IDS.site.apapa ? 7 : null,
        seasonalRules: null,
        effectiveFrom: EFFECTIVE_FROM,
      }),
    );
  }
  for (const n of AGENCY_NEGOTIATED_CARDS) {
    const isAccepted = n.negotiationStatus === 'accepted';
    await repo.save(
      repo.create({
        id: n.id,
        organizationId: IDS.org.accraOutdoor,
        siteId: n.siteId,
        agencyOrgId: n.agencyOrgId,
        targetOrgIds: n.targetOrgIds,
        rateTier: 'agency_negotiated',
        negotiationStatus: n.negotiationStatus,
        proposedByUserId: IDS.user.adaora,
        proposedByOrgId: IDS.org.omgWeca,
        acceptedAt: isAccepted ? ACCEPTED_AT : null,
        acceptedByUserId: isAccepted ? IDS.user.ama : null,
        declinedAt: null,
        declineReason: null,
        notes: n.notes,
        currency: siteCurrency(n.country),
        rates: { perDay: n.perDay, perWeek: n.perWeek, perMonth: n.perMonth },
        minBookingDays: null,
        seasonalRules: null,
        effectiveFrom: EFFECTIVE_FROM,
      }),
    );
  }
  console.log(
    `  rate cards: ${RATE_CARDS.length} rack + ${AGENCY_NEGOTIATED_CARDS.length} negotiated (${AGENCY_NEGOTIATED_CARDS.filter((c) => c.negotiationStatus === 'pending_partner_acceptance').length} pending partner acceptance)`,
  );
}
