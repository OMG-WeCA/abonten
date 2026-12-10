import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { computePlanCommercialSummary } from './plan-commercial';
import { buildPitchDeckPptx } from './pitch-deck-pptx.builder';
import { readZipEntries } from './ooxml-zip';

describe('Step 5: Editable .pptx Client Pitch Pack confidentiality & content', () => {
  it('generates valid multi-slide OOXML .pptx with executive KPIs, site cards, and zero agency buy/margin leakage', () => {
    const agencyCommercial = computePlanCommercialSummary({
      currency: 'NGN',
      countryCode: 'NG',
      budgetAmount: 20_000_000,
      budgetBasis: 'media_and_production',
      commercialModel: 'principal_margin',
      agencyFeePct: 15,
      vatPct: 7.5,
      arconVettingFee: 300_000,
      fxRef: 'NGN native',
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
          vendorName: 'Lagos Metro Boards Ltd',
          market: 'Ikeja',
          format: 'static',
          illuminated: true,
          dimensions: '12×4m',
          facing: 'SE',
          flightDays: 31,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 4_500_000,
          agencyBuyTotal: 2_417_891,
          clientMediaTotal: 3_150_000,
          productionCost: 200_000,
          permitMode: 'included',
          startDate: '2027-01-01',
          endDate: '2027-02-01',
          holdStatus: 'held',
          holdExpiresAt: '2026-12-13T18:00:00Z',
          isMustHave: true,
          internalNote: 'secret 60-day payment concession',
          clientNote: 'Prime evening approach to mall',
        },
      ],
    });

    const buf = buildPitchDeckPptx({
      versionNumber: 2,
      versionStatus: 'sent',
      lockedAtIso: '2026-12-10T10:00:00Z',
      campaignName: 'Unilever Lagos Q1 Burst',
      agencyName: 'mediaReach OMD Lagos',
      clientName: 'Unilever West Africa',
      flightStart: '2027-01-01',
      flightEnd: '2027-02-01',
      earliestHoldExpiresAt: '2026-12-13T18:00:00Z',
      agencyCommercial,
      audience: {
        targetDescription: 'ABC1 Adults 25–44',
        modeledOts: 2_443_000,
        reach1Plus: 612_000,
        reachNPlus: 285_000,
        targetThreshold: 3,
        avgFrequency: 3.99,
        localCoverage1PlusPct: 48.2,
        corridorCeiling1PlusPct: 71.5,
        feederReach1Plus: 142_000,
      },
    });

    const entries = readZipEntries(buf);
    assert.ok(entries['ppt/presentation.xml']);
    assert.ok(entries['ppt/slides/slide1.xml']);
    assert.ok(entries['ppt/slides/slide2.xml']);
    assert.ok(entries['ppt/slides/slide3.xml']);
    assert.ok(entries['ppt/slides/slide4.xml']);

    const allXml = Object.values(entries).join('\n');
    // Zero leakage of private buy rate, margin, or internalNote
    assert.equal(allXml.includes('2417891'), false);
    assert.equal(allXml.includes('2,417,891'), false);
    assert.equal(allXml.includes('732109'), false);
    assert.equal(allXml.includes('732,109'), false);
    assert.equal(allXml.includes('secret 60-day payment concession'), false);
    assert.equal(allXml.includes('Principal Margin'), false);

    // Client-facing pitch content present
    assert.equal(allXml.includes('Unilever Lagos Q1 Burst'), true);
    assert.equal(allXml.includes('Approve by 2026-12-13 18:00 UTC or partner holds lapse'), true);
    assert.equal(allXml.includes('Lagos Metro Boards Ltd'), true);
    assert.equal(allXml.includes('Prime evening approach to mall'), true);
    assert.equal(allXml.includes('3,150,000'), true);
  });
});
