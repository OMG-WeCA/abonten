import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  computePlanCommercialSummary,
  normalizeCommercialConfig,
  projectClientCommercialSummary,
} from './plan-commercial';
import { normalizePlanningDraft } from './planning-drafts.validation';

describe('plan-commercial canonical math', () => {
  const BASE_NOW = Date.parse('2026-12-10T10:00:00Z');

  it('reproduces the exact Unilever Lagos ₦20M commercial build-up and Media CPM (#1040)', () => {
    const summary = computePlanCommercialSummary({
      currency: 'NGN',
      budgetAmount: 20_000_000,
      budgetBasis: 'media_and_production',
      commercialModel: 'transparent_fee',
      agencyFeePct: 8,
      vatPct: 7.5,
      arconVettingFee: 300_000,
      fxRef: 'NGN native (1.00)',
      nowMs: BASE_NOW,
      audience: {
        modeledOts: 2_443_000,
        reach1Plus: 612_000,
        reachNPlus: 285_000,
        targetThreshold: 3,
        avgFrequency: 3.99,
      },
      lines: [
        {
          siteId: '00000000-0000-4000-8000-000000000001',
          faceId: '00000000-0000-4000-8000-000000000101',
          siteName: 'Ikeja City Mall Approach Unipole',
          faceName: 'Face A',
          vendorName: 'Lagos Metro Boards',
          market: 'Ikeja',
          format: 'static',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 4_500_000,
          agencyBuyTotal: 4_200_000,
          productionCost: 350_000,
          permitMode: 'included',
          permitCost: 250_000, // ignored when permitMode === 'included'
          holdStatus: 'held',
          holdExpiresAt: '2026-12-13T10:00:00Z',
          isMustHave: true,
        },
        {
          siteId: '00000000-0000-4000-8000-000000000002',
          faceId: '00000000-0000-4000-8000-000000000102',
          siteName: 'Lekki-Epe Expressway Gantry',
          faceName: 'Face B',
          vendorName: 'Atlantic Outdoor Media',
          market: 'Lekki',
          format: 'static',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 6_500_000,
          agencyBuyTotal: 6_000_000,
          productionCost: 400_000,
          permitMode: 'included',
          holdStatus: 'held',
          holdExpiresAt: '2026-12-12T18:00:00Z', // earliest expiry
        },
        {
          siteId: '00000000-0000-4000-8000-000000000003',
          faceId: '00000000-0000-4000-8000-000000000103',
          siteName: 'Victoria Island Adeola Odeku LED',
          faceName: 'Main Screen',
          vendorName: 'Island Digital Displays',
          market: 'Victoria Island',
          format: 'digital_led',
          flightDays: 28,
          billingUnit: 'week',
          billingQuantity: 4,
          rateCardTotal: 6_400_000,
          agencyBuyTotal: 6_000_000,
          productionCost: 300_000,
          permitMode: 'included',
          holdStatus: 'held',
          holdExpiresAt: '2026-12-14T10:00:00Z',
        },
      ],
    });

    assert.equal(summary.mediaSubtotal, 16_200_000);
    assert.equal(summary.productionSubtotal, 1_050_000);
    assert.equal(summary.arconVettingFee, 300_000);
    assert.equal(summary.productionAndVettingSubtotal, 1_350_000);
    assert.equal(summary.permitPassThroughSubtotal, 0);
    assert.equal(summary.agencyFee, 1_296_000);
    assert.equal(summary.agencyMarginSubtotal, 0);
    assert.equal(summary.taxableSubtotal, 18_846_000);
    assert.equal(summary.vatAmount, 1_413_450);
    assert.equal(summary.grandTotalPayable, 20_259_450);

    // Canonical budget basis checks
    assert.equal(summary.againstBudgetAmount, 17_550_000);
    assert.equal(summary.againstBudgetPct, 87.8);
    assert.equal(summary.remainingBudget, 2_450_000);
    assert.equal(summary.overBudget, false);
    assert.equal(summary.billedOnTopAmount, 2_709_450);
    assert.equal(summary.againstBudgetAmount + summary.billedOnTopAmount, summary.grandTotalPayable);

    // Canonical Media CPM
    assert.equal(summary.mediaCpm, 6631);

    // Hold deadline = earliest hold expiry
    assert.equal(summary.holds.allLinesHeld, true);
    assert.equal(summary.holds.hasLapsedHold, false);
    assert.equal(summary.holds.earliestHoldExpiresAt, '2026-12-12T18:00:00.000Z');
  });

  it('keeps againstBudgetAmount + billedOnTopAmount === grandTotalPayable across all budget bases', () => {
    for (const budgetBasis of ['media_only', 'media_and_production', 'gross_incl_tax'] as const) {
      const summary = computePlanCommercialSummary({
        currency: 'NGN',
        budgetAmount: 10_000_000,
        budgetBasis,
        commercialModel: 'transparent_fee',
        agencyFeePct: 10,
        vatPct: 7.5,
        arconVettingFee: 250_000,
        lines: [
          {
            siteId: '00000000-0000-4000-8000-000000000010',
            faceId: '00000000-0000-4000-8000-000000000110',
            flightDays: 28,
            billingUnit: 'month',
            billingQuantity: 1,
            rateCardTotal: 8_000_000,
            agencyBuyTotal: 7_000_000,
            productionCost: 500_000,
            permitMode: 'pass_through',
            permitCost: 180_000,
          },
        ],
      });
      assert.equal(
        Math.round((summary.againstBudgetAmount + summary.billedOnTopAmount) * 100) / 100,
        summary.grandTotalPayable,
        `failed invariant for ${budgetBasis}`,
      );
      if (budgetBasis === 'media_only') {
        assert.equal(summary.againstBudgetAmount, 7_000_000);
      } else if (budgetBasis === 'media_and_production') {
        assert.equal(summary.againstBudgetAmount, 7_930_000); // 7M + 500k + 250k + 180k
      } else {
        assert.equal(summary.againstBudgetAmount, summary.grandTotalPayable);
        assert.equal(summary.billedOnTopAmount, 0);
      }
    }
  });

  it('never stacks agency fee on principal margin and strips private rates in client projection (#1037)', () => {
    const summary = computePlanCommercialSummary({
      currency: 'NGN',
      budgetAmount: 5_000_000,
      budgetBasis: 'media_and_production',
      commercialModel: 'principal_margin',
      agencyFeePct: 15, // MUST be forced to 0 under principal_margin
      vatPct: 7.5,
      arconVettingFee: 0,
      lines: [
        {
          siteId: '00000000-0000-4000-8000-000000000020',
          faceId: '00000000-0000-4000-8000-000000000120',
          siteName: 'Third Mainland Bridge East',
          faceName: 'Face A',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 3_500_000,
          agencyBuyTotal: 2_417_891, // distinct private buying rate
          clientMediaTotal: 3_150_000, // client selling rate
          productionCost: 200_000,
          permitMode: 'included',
          internalNote: 'vendor gave extra 5% for 60-day payment',
          clientNote: 'Prime evening commuter facing',
        },
      ],
    });

    assert.equal(summary.effectiveAgencyFeePct, 0);
    assert.equal(summary.agencyFee, 0);
    assert.equal(summary.mediaSubtotal, 3_150_000);
    assert.equal(summary.agencyBuySubtotal, 2_417_891);
    assert.equal(summary.agencyMarginSubtotal, 732_109);

    const clientView = projectClientCommercialSummary(summary);
    const serialized = JSON.stringify(clientView);

    // Zero leakage of private buying rate, margin, internalNote, or internal keys (#1037, #1048)
    assert.equal(serialized.includes('2417891'), false);
    assert.equal(serialized.includes('732109'), false);
    assert.equal(serialized.includes('agencyBuy'), false);
    assert.equal(serialized.includes('agencyMargin'), false);
    assert.equal(serialized.includes('agencyDiscount'), false);
    assert.equal(serialized.includes('60-day payment'), false);
    assert.equal(serialized.includes('internalNote'), false);
    assert.equal(clientView.lines[0].clientNote, 'Prime evening commuter facing');
    assert.equal(clientView.mediaSubtotal, 3_150_000);
    assert.equal(clientView.grandTotalPayable, summary.grandTotalPayable);
  });

  it('defaults tax and regulatory labels by WeCA market (Douala CM XAF uses 19.25% TVA, no Nigerian LASAA/ARCON, #1049)', () => {
    const summary = computePlanCommercialSummary({
      currency: 'XAF',
      countryCode: 'CM',
      budgetAmount: 15_000_000,
      budgetBasis: 'media_and_production',
      commercialModel: 'transparent_fee',
      agencyFeePct: 10,
      // vatPct intentionally omitted -> defaults to Cameroon 19.25% TVA
      arconVettingFee: 0,
      lines: [
        {
          siteId: '00000000-0000-4000-8000-000000000040',
          faceId: '00000000-0000-4000-8000-000000000140',
          siteName: 'Boulevard de la Liberté Douala',
          faceName: 'Face A',
          market: 'Douala',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 10_000_000,
          agencyBuyTotal: 10_000_000,
          productionCost: 0,
          permitMode: 'included',
        },
      ],
    });

    assert.equal(summary.countryCode, 'CM');
    assert.equal(summary.vatPct, 19.25);
    assert.equal(summary.taxLabel, 'TVA');
    assert.equal(summary.permitLabel, 'Municipal Signage Permit');
    assert.equal(summary.permitLabel.includes('LASAA'), false);
    assert.equal(summary.vettingLabel.includes('ARCON'), false);
    // 10,000,000 media + 1,000,000 agency fee = 11,000,000 * 19.25% = 2,117,500
    assert.equal(summary.agencyFee, 1_000_000);
    assert.equal(summary.vatAmount, 2_117_500);
    assert.equal(summary.grandTotalPayable, 13_117_500);
  });

  it('auto-detects lapsed holds against reference clock (#1029)', () => {
    const summary = computePlanCommercialSummary({
      currency: 'NGN',
      budgetAmount: 5_000_000,
      budgetBasis: 'media_only',
      commercialModel: 'transparent_fee',
      agencyFeePct: 8,
      vatPct: 7.5,
      arconVettingFee: 0,
      nowMs: BASE_NOW,
      lines: [
        {
          siteId: '00000000-0000-4000-8000-000000000030',
          faceId: '00000000-0000-4000-8000-000000000130',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 2_000_000,
          agencyBuyTotal: 2_000_000,
          holdStatus: 'held',
          holdExpiresAt: '2026-12-10T09:59:59Z', // 1 second in the past
        },
      ],
    });

    assert.equal(summary.lines[0].effectiveHoldStatus, 'lapsed');
    assert.equal(summary.holds.lapsedCount, 1);
    assert.equal(summary.holds.hasLapsedHold, true);
    assert.equal(summary.holds.allLinesHeld, false);
    assert.equal(summary.holds.earliestHoldExpiresAt, null);
  });

  it('validates commercial config inside normalizePlanningDraft and rejects malformed inputs', () => {
    const normalized = normalizePlanningDraft({
      version: 1,
      window: { startDate: '2026-12-15', endDate: '2027-01-12' },
      country: 'NG',
      query: '',
      format: 'all',
      budget: '20000000',
      currency: 'NGN',
      faces: [],
      commercial: {
        version: 1,
        clientOrgId: '00000000-0000-4000-8000-000000000099',
        clientName: 'Unilever West Africa',
        campaignName: 'Q1 Lagos Launch',
        budgetBasis: 'media_and_production',
        commercialModel: 'transparent_fee',
        agencyFeePct: 8,
        vatPct: 7.5,
        arconVettingFee: 300_000,
        permitDefaultMode: 'included',
        holdWindowHours: 72,
        poiFocusEnabled: false,
        activeStage: 'brief',
        mustHaveSiteIds: ['00000000-0000-4000-8000-000000000001'],
        exclusions: { areas: ['Apapa'], vendorNames: ['Demo Vendor'] },
      },
    });
    assert.equal(normalized.commercial?.clientName, 'Unilever West Africa');
    assert.equal(normalized.commercial?.budgetBasis, 'media_and_production');
    assert.equal(normalized.commercial?.holdWindowHours, 72);

    assert.throws(() =>
      normalizeCommercialConfig({
        version: 1,
        budgetBasis: 'media_only',
        commercialModel: 'transparent_fee',
        agencyFeePct: 8,
        vatPct: 7.5,
        arconVettingFee: 0,
        permitDefaultMode: 'included',
        holdWindowHours: 99, // unsupported hold window
      }),
    );
  });
});
