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
          gps: { latitude: 6.6142, longitude: 3.3581 },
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

    // Minimal valid 1x1 PNG header bytes for embedded map & site photo verification (#1077, #1078)
    const fakePng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );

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
      mapImage: { data: fakePng, ext: 'png' },
      sitePhotos: {
        '00000000-0000-4000-8000-000000000001': { data: fakePng, ext: 'png' },
      },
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
    assert.ok(entries['ppt/slides/slide1.xml']); // Executive Summary (light agency-branded)
    assert.ok(entries['ppt/slides/slide2.xml']); // Corridor Map & Site Coverage (#1077)
    assert.ok(entries['ppt/slides/slide3.xml']); // Media Investment & Market Mix
    assert.ok(entries['ppt/slides/slide4.xml']); // Site Cards with embedded reference photo (#1078)
    assert.ok(entries['ppt/slides/slide5.xml']); // Appendix Methodology (#1079)
    assert.ok(entries['ppt/media/corridor-map-1.png']);
    assert.ok(entries['ppt/media/site-1-2.png']);

    const allXml = Object.values(entries).join('\n');
    // Zero leakage of private buy rate, margin, or internalNote
    assert.equal(allXml.includes('2417891'), false);
    assert.equal(allXml.includes('2,417,891'), false);
    assert.equal(allXml.includes('732109'), false);
    assert.equal(allXml.includes('732,109'), false);
    assert.equal(allXml.includes('secret 60-day payment concession'), false);
    assert.equal(allXml.includes('Principal Margin'), false);

    // Light theme, agency branding, WAT timezone, singular '1 Face', human format 'Static', embedded <p:pic>
    assert.equal(entries['ppt/slides/slide1.xml'].includes('MEDIAREACH OMD LAGOS'), true);
    assert.equal(entries['ppt/slides/slide1.xml'].includes('1 Face'), true);
    assert.equal(entries['ppt/slides/slide1.xml'].includes('1 Faces'), false);
    assert.equal(entries['ppt/slides/slide2.xml'].includes('<p:pic>'), true);
    assert.equal(entries['ppt/slides/slide4.xml'].includes('<p:pic>'), true);
    assert.equal(entries['ppt/slides/slide4.xml'].includes('Static ·'), true);
    assert.equal(entries['ppt/slides/slide5.xml'].includes('APPENDIX — AUDIENCE METHODOLOGY'), true);
    assert.equal(allXml.includes('Approve by 2026-12-13 19:00 WAT or partner holds lapse'), true);
    assert.equal(allXml.includes('Lagos Metro Boards Ltd'), true);
    assert.equal(allXml.includes('Prime evening approach to mall'), true);
    assert.equal(allXml.includes('3,150,000'), true);
  });
});
