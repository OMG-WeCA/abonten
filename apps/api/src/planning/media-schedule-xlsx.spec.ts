import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { computePlanCommercialSummary } from './plan-commercial';
import { buildMediaScheduleXlsx } from './media-schedule-xlsx.builder';
import { readZipEntries } from './ooxml-zip';

describe('Step 4: Server-side .xlsx Media Schedule (#1030, #1037, #1040, #1048, #1049)', () => {
  const BASE_NOW = Date.parse('2026-12-10T10:00:00Z');

  it('physically omits agency buy rate, discount %, margin, and internalNote from EVERY XML entry in client .xlsx (#1037, #1048)', () => {
    const agencyCommercial = computePlanCommercialSummary({
      currency: 'NGN',
      countryCode: 'NG',
      budgetAmount: 5_000_000,
      budgetBasis: 'media_and_production',
      commercialModel: 'principal_margin',
      agencyFeePct: 15, // forced to 0 under principal_margin
      vatPct: 7.5,
      arconVettingFee: 300_000,
      fxRef: 'NGN native',
      nowMs: BASE_NOW,
      lines: [
        {
          siteId: '00000000-0000-4000-8000-000000000020',
          faceId: '00000000-0000-4000-8000-000000000120',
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
          rateCardTotal: 3_500_000,
          agencyBuyTotal: 2_417_891, // distinct private buying rate
          clientMediaTotal: 3_150_000, // client selling rate (margin = 732,109)
          productionCost: 200_000,
          permitMode: 'included',
          startDate: '2027-01-01',
          endDate: '2027-02-01',
          holdStatus: 'held',
          holdExpiresAt: '2026-12-13T18:00:00Z',
          isMustHave: true,
          internalNote: 'vendor gave extra 5% for 60-day payment',
          clientNote: 'Prime evening approach toward mall',
        },
      ],
    });

    const clientBuf = buildMediaScheduleXlsx({
      view: 'client',
      versionNumber: 2,
      versionStatus: 'sent',
      lockedAtIso: '2026-12-10T10:00:00Z',
      campaignName: 'Unilever Lagos Q1',
      agencyName: 'mediaReach OMD Lagos',
      clientName: 'Unilever West Africa',
      flightStart: '2027-01-01',
      flightEnd: '2027-02-01',
      earliestHoldExpiresAt: '2026-12-13T18:00:00Z',
      agencyCommercial,
      audience: {
        targetDescription: 'ABC1 Adults 25–44',
        modeledOts: 1_200_000,
        reach1Plus: 320_000,
        reachNPlus: 145_000,
        targetThreshold: 3,
        avgFrequency: 3.75,
      },
    });

    const clientEntries = readZipEntries(clientBuf);
    assert.ok(clientEntries['xl/workbook.xml']);
    assert.ok(clientEntries['xl/worksheets/sheet1.xml']);
    assert.ok(clientEntries['xl/worksheets/sheet2.xml']);

    const allClientXml = Object.values(clientEntries).join('\n');

    // Zero hidden sheets or hidden columns
    assert.equal(allClientXml.includes('state="hidden"'), false);
    assert.equal(allClientXml.includes('state="veryHidden"'), false);
    assert.equal(allClientXml.includes('hidden="1"'), false);

    // STRICT #1037, #1048, #1119, #1121 ASSERTIONS: private buy rate, margin, discount, internalNote,
    // and vendor Rate Card column MUST NOT appear anywhere in principal_margin client .xlsx
    assert.equal(allClientXml.includes('2417891'), false);
    assert.equal(allClientXml.includes('2,417,891'), false);
    assert.equal(allClientXml.includes('732109'), false);
    assert.equal(allClientXml.includes('732,109'), false);
    assert.equal(allClientXml.includes('Rate Card'), false);
    assert.equal(allClientXml.includes('Agency Buy Rate'), false);
    assert.equal(allClientXml.includes('Agency Discount'), false);
    assert.equal(allClientXml.includes('Principal Margin'), false);
    assert.equal(allClientXml.includes('AGENCY INTERNAL MARGIN'), false);
    assert.equal(allClientXml.includes('60-day payment'), false);
    assert.equal(allClientXml.includes('Agency Internal Note'), false);

    // Client-visible fields ARE present (with market-local WAT timezone for NG, #1073)
    assert.equal(allClientXml.includes('3150000'), true);
    assert.equal(allClientXml.includes('Prime evening approach toward mall'), true);
    assert.equal(allClientXml.includes('Lagos Metro Boards Ltd'), true);
    assert.equal(allClientXml.includes('Approve by 2026-12-13 19:00 WAT or partner holds lapse'), true);
    assert.equal(allClientXml.includes('<mergeCell ref="A1:'), true);
    assert.equal(allClientXml.includes('orientation="landscape" fitToWidth="1"'), true);
    assert.equal(allClientXml.includes('_xlnm.Print_Titles'), true);

    // Agency internal export DOES contain agency buy rate, margin, and internalNote
    const agencyBuf = buildMediaScheduleXlsx({
      view: 'agency',
      versionNumber: 2,
      versionStatus: 'sent',
      lockedAtIso: '2026-12-10T10:00:00Z',
      campaignName: 'Unilever Lagos Q1',
      agencyName: 'mediaReach OMD Lagos',
      clientName: 'Unilever West Africa',
      flightStart: '2027-01-01',
      flightEnd: '2027-02-01',
      earliestHoldExpiresAt: '2026-12-13T18:00:00Z',
      agencyCommercial,
      audience: null,
    });
    const allAgencyXml = Object.values(readZipEntries(agencyBuf)).join('\n');
    assert.equal(allAgencyXml.includes('2417891'), true);
    assert.equal(allAgencyXml.includes('732109'), true);
    assert.equal(allAgencyXml.includes('60-day payment'), true);
  });

  it('produces live Excel formulas, weekly flighting grid, and exact Unilever ₦20M naira & CPM parity (#1030, #1040)', () => {
    const agencyCommercial = computePlanCommercialSummary({
      currency: 'NGN',
      countryCode: 'NG',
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
          siteName: 'Ikeja City Mall Unipole',
          faceName: 'Face A',
          vendorName: 'Lagos Metro Boards Ltd',
          market: 'Ikeja',
          format: 'static',
          illuminated: true,
          dimensions: '12×4m',
          facing: 'SE',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 4_500_000,
          agencyBuyTotal: 4_200_000,
          productionCost: 350_000,
          permitMode: 'included',
          startDate: '2027-01-01',
          endDate: '2027-01-29',
          holdStatus: 'held',
          holdExpiresAt: '2026-12-12T18:00:00Z',
        },
        {
          siteId: '00000000-0000-4000-8000-000000000002',
          faceId: '00000000-0000-4000-8000-000000000102',
          siteName: 'Lekki-Epe Gantry',
          faceName: 'Face B',
          vendorName: 'Atlantic Outdoor Media',
          market: 'Lekki',
          format: 'static',
          illuminated: true,
          dimensions: '18×5m',
          facing: 'E',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 6_500_000,
          agencyBuyTotal: 6_000_000,
          productionCost: 400_000,
          permitMode: 'included',
          startDate: '2027-01-01',
          endDate: '2027-01-29',
          holdStatus: 'held',
          holdExpiresAt: '2026-12-13T18:00:00Z',
        },
        {
          siteId: '00000000-0000-4000-8000-000000000003',
          faceId: '00000000-0000-4000-8000-000000000103',
          siteName: 'VI Adeola Odeku LED',
          faceName: 'Main Screen',
          vendorName: 'Island Digital Displays',
          market: 'Victoria Island',
          format: 'digital_led',
          illuminated: true,
          dimensions: '10×6m',
          facing: 'NW',
          flightDays: 28,
          billingUnit: 'week',
          billingQuantity: 4,
          rateCardTotal: 6_400_000,
          agencyBuyTotal: 6_000_000,
          productionCost: 300_000,
          permitMode: 'included',
          startDate: '2027-01-01',
          endDate: '2027-01-29',
          holdStatus: 'held',
          holdExpiresAt: '2026-12-14T18:00:00Z',
        },
      ],
    });

    const buf = buildMediaScheduleXlsx({
      view: 'client',
      versionNumber: 2,
      versionStatus: 'approved',
      lockedAtIso: '2026-12-10T10:00:00Z',
      campaignName: 'Unilever Lagos Q1 Burst',
      agencyName: 'mediaReach OMD Lagos',
      clientName: 'Unilever West Africa',
      flightStart: '2027-01-01',
      flightEnd: '2027-01-29',
      earliestHoldExpiresAt: '2026-12-12T18:00:00Z',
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
        distribution: [
          { opportunities: 1, people: 180_000 },
          { opportunities: 2, people: 147_000 },
          { opportunities: 3, people: 285_000 },
        ],
      },
    });

    const entries = readZipEntries(buf);
    const s1 = entries['xl/worksheets/sheet1.xml'];
    const s2 = entries['xl/worksheets/sheet2.xml'];

    // Live Excel formulas present
    assert.equal(s1.includes('<f>SUM(M8:M10)</f><v>16200000</v>'), true);
    assert.equal(s1.includes('<v>1296000</v>'), true); // 8% agency fee
    assert.equal(s1.includes('<v>1413450</v>'), true); // 7.5% VAT
    assert.equal(s1.includes('<v>20259450</v>'), true); // Grand Total Payable
    assert.equal(s1.includes('<v>17550000</v>'), true); // Against Budget (87.8%)
    assert.equal(s1.includes('<v>2709450</v>'), true); // Billed on top

    // Weekly flighting grid W1..W4 shaded, approved status copy, human formats & 3+ tail (#1073)
    assert.equal(s1.includes('<t>W1</t>'), true);
    assert.equal(s1.includes('<t>W4</t>'), true);
    assert.equal(s1.includes('<t>■</t>'), true);
    assert.equal(s1.includes('Confirm exact v2 bookings by 2026-12-12 19:00 WAT'), true);
    assert.equal(s1.includes('<t>Digital LED</t>'), true);
    assert.equal(s1.includes('LASAA Signage Permit Policy'), true);
    assert.equal(s1.includes('LASAA Signage Permit Fee (NGN)'), true);

    // Sheet 2 Summary & Audience with canonical Media CPM = 6631 and 3+ tail label
    assert.equal(s2.includes('TOTALS BY MARKET'), true);
    assert.equal(s2.includes('TOTALS BY FORMAT'), true);
    assert.equal(s2.includes('TOTALS BY MEDIA PARTNER'), true);
    assert.equal(s2.includes('<v>6631</v>'), true);
    assert.equal(s2.includes('<t>3+</t>'), true);
  });

  it('switches full-year Jan–Dec campaigns to monthly flighting columns so September boards are shaded (#1072)', () => {
    const annualSummary = computePlanCommercialSummary({
      currency: 'NGN',
      countryCode: 'NG',
      budgetAmount: 50_000_000,
      budgetBasis: 'media_only',
      commercialModel: 'transparent_fee',
      agencyFeePct: 8,
      vatPct: 7.5,
      arconVettingFee: 0,
      lines: [
        {
          siteId: '00000000-0000-4000-8000-000000000060',
          faceId: '00000000-0000-4000-8000-000000000160',
          siteName: 'Victoria Island September Burst',
          faceName: 'Face A',
          vendorName: 'Atlantic Outdoor Media',
          market: 'Victoria Island',
          format: 'static',
          flightDays: 30,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 4_000_000,
          agencyBuyTotal: 4_000_000,
          startDate: '2027-09-01',
          endDate: '2027-10-01',
        },
      ],
    });
    const entries = readZipEntries(
      buildMediaScheduleXlsx({
        view: 'client',
        versionNumber: 1,
        versionStatus: 'sent',
        lockedAtIso: '2026-12-10T10:00:00Z',
        campaignName: 'Annual Brand Presence 2027',
        agencyName: 'mediaReach OMD Lagos',
        clientName: 'Unilever West Africa',
        flightStart: '2027-01-01',
        flightEnd: '2028-01-01',
        earliestHoldExpiresAt: '2026-12-15T12:00:00Z',
        agencyCommercial: annualSummary,
        audience: null,
      }),
    );
    const s1 = entries['xl/worksheets/sheet1.xml'];
    assert.equal(s1.includes('<t>Jan</t>'), true);
    assert.equal(s1.includes('<t>Sep</t>'), true);
    assert.equal(s1.includes('<t>Dec</t>'), true);
    // Exactly one shaded month cell (September)
    const shadedMatches = s1.match(/<t>■<\/t>/g) ?? [];
    assert.equal(shadedMatches.length, 1);
  });

  it('uses market-native TVA (19.25%) and omits Nigerian LASAA/ARCON for a Douala CM XAF plan (#1049)', () => {
    const cmSummary = computePlanCommercialSummary({
      currency: 'XAF',
      countryCode: 'CM',
      budgetAmount: 15_000_000,
      budgetBasis: 'media_and_production',
      commercialModel: 'transparent_fee',
      agencyFeePct: 10,
      arconVettingFee: 0,
      lines: [
        {
          siteId: '00000000-0000-4000-8000-000000000050',
          faceId: '00000000-0000-4000-8000-000000000150',
          siteName: 'Boulevard de la Liberté',
          faceName: 'Face A',
          vendorName: 'Douala Affichage SARL',
          market: 'Douala',
          format: 'static',
          flightDays: 31,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 10_000_000,
          agencyBuyTotal: 10_000_000,
          productionCost: 0,
          permitMode: 'included',
        },
      ],
    });
    const entries = readZipEntries(
      buildMediaScheduleXlsx({
        view: 'client',
        versionNumber: 1,
        versionStatus: 'locked',
        lockedAtIso: '2026-12-10T10:00:00Z',
        campaignName: 'Douala Brand Launch',
        agencyName: 'OMD Central Africa',
        clientName: 'Client CM',
        flightStart: '2027-01-01',
        flightEnd: '2027-02-01',
        earliestHoldExpiresAt: null,
        agencyCommercial: cmSummary,
        audience: null,
      }),
    );
    const allXml = Object.values(entries).join('\n');
    assert.equal(allXml.includes('TVA (19.25%)'), true);
    assert.equal(allXml.includes('<v>2117500</v>'), true);
    assert.equal(allXml.includes('LASAA'), false);
    assert.equal(allXml.includes('ARCON'), false);
  });

  it('prints Rate on request for unpriced boards, excludes them from totals/CPM, and shows live availability labels (#1191)', () => {
    const draftCommercial = computePlanCommercialSummary({
      currency: 'NGN',
      countryCode: 'NG',
      budgetAmount: 10_000_000,
      budgetBasis: 'media_and_production',
      commercialModel: 'transparent_fee',
      agencyFeePct: 8,
      vatPct: 7.5,
      arconVettingFee: 0,
      nowMs: BASE_NOW,
      audience: {
        modeledOts: 1_500_000,
        reach1Plus: 400_000,
        reachNPlus: 190_000,
        targetThreshold: 4,
        avgFrequency: 3.75,
      },
      lines: [
        {
          siteId: '00000000-0000-4000-8000-000000000071',
          faceId: '00000000-0000-4000-8000-000000000171',
          siteName: 'Ikeja Priced Unipole',
          faceName: 'Face A',
          vendorName: 'Lagos Metro Boards Ltd',
          market: 'Ikeja',
          format: 'static',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 4_000_000,
          agencyBuyTotal: 4_000_000,
          startDate: '2027-01-01',
          endDate: '2027-01-29',
          holdStatus: 'not_held',
          availabilityLabel: 'Available',
        },
        {
          siteId: '00000000-0000-4000-8000-000000000072',
          faceId: '00000000-0000-4000-8000-000000000172',
          siteName: 'Accra Unpriced In NGN Plan',
          faceName: 'Face B',
          vendorName: 'Accra Outdoor Media',
          market: 'Accra',
          format: 'digital_led',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 99_999,
          agencyBuyTotal: 99_999,
          rateOnRequest: true,
          startDate: '2027-01-01',
          endDate: '2027-01-29',
          holdStatus: 'unavailable',
          availabilityLabel: 'Held by another buyer',
        },
      ],
    });

    assert.equal(draftCommercial.unpricedLineCount, 1);
    assert.equal(draftCommercial.mediaSubtotal, 4_000_000);
    assert.equal(draftCommercial.mediaCpm, null);

    const entries = readZipEntries(
      buildMediaScheduleXlsx({
        view: 'client',
        isIndicativeDraft: true,
        versionNumber: 0,
        versionStatus: 'indicative_draft',
        lockedAtIso: '2026-12-10T10:00:00Z',
        campaignName: 'Working Draft Mix',
        agencyName: 'mediaReach OMD Lagos',
        clientName: 'Unilever West Africa',
        flightStart: '2027-01-01',
        flightEnd: '2027-01-29',
        earliestHoldExpiresAt: null,
        agencyCommercial: draftCommercial,
        audience: null,
      }),
    );
    const s1 = entries['xl/worksheets/sheet1.xml'];
    assert.equal(s1.includes('Rate on request'), true);
    assert.equal(s1.includes('Held by another buyer'), true);
    assert.equal(s1.includes('1/2 Available · 1 unavailable'), true);
    assert.equal(s1.includes('swap unavailable'), false);
    assert.equal(s1.includes('1 board rate on request (excluded from totals)'), true);
    assert.equal(s1.includes('99999'), false);
    assert.equal(s1.includes('<v>4000000</v>'), true);
  });
});
