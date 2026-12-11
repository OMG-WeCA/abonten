import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { computePlanCommercialSummary } from './plan-commercial';
import {
  buildPitchDeckPptx,
  computeImagePlacement,
  getImageDimensions,
} from './pitch-deck-pptx.builder';
import {
  buildCostReachChartSvg,
  projectClientAudienceSnapshot,
} from './cost-reach-chart.builder';
import { readZipEntries } from './ooxml-zip';

function makePngWithDimensions(width: number, height: number): Buffer {
  // Valid PNG signature + IHDR chunk carrying exact pixel dimensions
  const buf = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  return buf;
}

describe('Step 5: Editable .pptx Client Pitch Pack & Cost-vs-Reach Chart (#1077-#1087)', () => {
  it('generates valid multi-slide OOXML .pptx with Map, Cost-vs-Reach slide, undistorted portrait/landscape photos, and zero agency buy/margin leakage', () => {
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
        {
          siteId: '00000000-0000-4000-8000-000000000002',
          faceId: '00000000-0000-4000-8000-000000000102',
          siteName: 'Lekki-Ikoyi Link Bridge LED',
          faceName: 'Face A',
          vendorName: 'Lagos Metro Boards Ltd',
          market: 'Lekki',
          format: 'digital_led',
          illuminated: true,
          dimensions: '14×6m',
          facing: 'W',
          gps: { latitude: 6.4531, longitude: 3.4578 },
          flightDays: 31,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 5_000_000,
          agencyBuyTotal: 2_582_109,
          clientMediaTotal: 3_350_000,
          productionCost: 0,
          permitMode: 'included',
          startDate: '2027-01-01',
          endDate: '2027-02-01',
          holdStatus: 'held',
          holdExpiresAt: '2026-12-13T18:00:00Z',
          isMustHave: false,
          internalNote: 'internal rebate tier 2',
          clientNote: 'High-dwell toll approach',
        },
      ],
    });

    const portraitJpgPath = path.resolve(
      __dirname,
      '../../../web/public/images/hero-billboard.jpg',
    );
    const portraitPhoto = fs.existsSync(portraitJpgPath)
      ? fs.readFileSync(portraitJpgPath)
      : makePngWithDimensions(1920, 2560);
    const portraitExt: 'jpg' | 'png' = fs.existsSync(portraitJpgPath) ? 'jpg' : 'png';
    const landscapePng = makePngWithDimensions(1600, 900);
    const mapPng = makePngWithDimensions(1920, 1360);

    // #1087: Verify pixel dimension extraction and zero-distortion placement
    const pDims = getImageDimensions(portraitPhoto);
    assert.deepEqual(pDims, { width: 1920, height: 2560 });
    const lDims = getImageDimensions(landscapePng);
    assert.deepEqual(lDims, { width: 1600, height: 900 });

    const cardBox = { x: 500000, y: 980000, w: 5400000, h: 2250000 };
    const placedPortrait = computeImagePlacement(pDims, cardBox, 'auto');
    assert.equal(placedPortrait.letterboxed, true);
    assert.equal(placedPortrait.srcRect, undefined);
    // Exact 3:4 portrait aspect preserved inside 2250000 height -> w = 1687500
    assert.equal(placedPortrait.w, 1687500);
    assert.equal(placedPortrait.h, 2250000);

    const placedLandscape = computeImagePlacement(lDims, cardBox, 'auto');
    assert.equal(placedLandscape.letterboxed, false);
    assert.ok(placedLandscape.srcRect);
    assert.equal(placedLandscape.srcRect!.l, 0);
    assert.equal(placedLandscape.srcRect!.r, 0);
    // 16:9 (1.778) in 2.4:1 frame crops ~12.96% off top & bottom -> t=b=12963
    assert.ok(placedLandscape.srcRect!.t >= 12900 && placedLandscape.srcRect!.t <= 13000);
    assert.equal(placedLandscape.srcRect!.t, placedLandscape.srcRect!.b);

    const audience = {
      targetDescription: 'ABC1 Adults 25–44',
      modeledOts: 2_443_000,
      reach1Plus: 612_000,
      reachNPlus: 285_000,
      targetThreshold: 3,
      avgFrequency: 3.99,
      localCoverage1PlusPct: 48.2,
      corridorCeiling1PlusPct: 71.5,
      feederReach1Plus: 142_000,
      mixComparison: {
        frontier: [
          { cost: 2_417_891, faceCount: 1, reach1Plus: 380_000, reachNPlus: 140_000 },
          { cost: 5_000_000, faceCount: 2, reach1Plus: 612_000, reachNPlus: 285_000 },
          { cost: 7_350_000, faceCount: 4, reach1Plus: 672_000, reachNPlus: 330_000 },
        ],
        efficientMix: {
          cost: 5_000_000,
          faceCount: 2,
          reach1Plus: 612_000,
          reachNPlus: 285_000,
          spendSavedPct: 32,
          reachCapturePct: 91,
        },
        maxReachMix: {
          cost: 7_350_000,
          faceCount: 4,
          reach1Plus: 672_000,
          reachNPlus: 330_000,
        },
      },
    };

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
      mapImage: { data: mapPng, ext: 'png' },
      sitePhotos: {
        '00000000-0000-4000-8000-000000000001': { data: portraitPhoto, ext: portraitExt },
        '00000000-0000-4000-8000-000000000002': { data: landscapePng, ext: 'png' },
      },
      audience,
    });

    const entries = readZipEntries(buf);
    assert.ok(entries['ppt/presentation.xml']);
    assert.ok(entries['ppt/slides/slide1.xml']); // Executive Summary
    assert.ok(entries['ppt/slides/slide2.xml']); // Corridor Map (#1077)
    assert.ok(entries['ppt/slides/slide3.xml']); // Media Investment & Market Mix
    assert.ok(entries['ppt/slides/slide4.xml']); // Cost vs. Reach Efficiency (#1086)
    assert.ok(entries['ppt/slides/slide5.xml']); // Site Cards with portrait+landscape photos (#1078, #1087)
    assert.ok(entries['ppt/slides/slide6.xml']); // Appendix Methodology (#1079)
    assert.ok(entries['ppt/media/corridor-map-1.png']);
    assert.ok(entries[`ppt/media/site-1-2.${portraitExt}`]);
    assert.ok(entries['ppt/media/site-2-3.png']);

    const allXml = Object.values(entries).join('\n');
    // Zero leakage of private buy rates, margin, or internalNote
    assert.equal(allXml.includes('2417891'), false);
    assert.equal(allXml.includes('2,417,891'), false);
    assert.equal(allXml.includes('2582109'), false);
    assert.equal(allXml.includes('2,582,109'), false);
    assert.equal(allXml.includes('1,500,000'), false); // 6.5M client - 5.0M buy = 1.5M margin
    assert.equal(allXml.includes('secret 60-day payment concession'), false);
    assert.equal(allXml.includes('internal rebate tier 2'), false);
    assert.equal(allXml.includes('Principal Margin'), false);

    // #1086 Cost-vs-Reach Slide assertions
    assert.equal(entries['ppt/slides/slide4.xml'].includes('WHY THIS MIX — COST VS. REACH EFFICIENCY'), true);
    assert.equal(entries['ppt/slides/slide4.xml'].includes('Recommended (2f · -32%)'), true);
    assert.equal(entries['ppt/slides/slide4.xml'].includes('Max-Reach (4f)'), true);
    assert.equal(entries['ppt/slides/slide4.xml'].includes('91% of max'), true);

    // #1087 Portrait letterbox (cx="1687500") + Landscape srcRect crop on Site Slide 5
    assert.equal(entries['ppt/slides/slide5.xml'].includes('cx="1687500" cy="2250000"'), true);
    assert.equal(entries['ppt/slides/slide5.xml'].includes('<a:srcRect l="0" t="12963" r="0" b="12963"/>'), true);
    assert.equal(entries['ppt/slides/slide5.xml'].includes('noChangeAspect="1"'), true);
    assert.equal(entries['ppt/slides/slide5.xml'].includes('Static ·'), true);
    assert.equal(entries['ppt/slides/slide6.xml'].includes('APPENDIX — AUDIENCE METHODOLOGY'), true);
    assert.equal(allXml.includes('Approve by 2026-12-13 19:00 WAT or partner holds lapse'), true);

    // #1086 Standalone Cost-vs-Reach SVG chart & client audience projection
    const projectedAudience = projectClientAudienceSnapshot(agencyCommercial, audience);
    assert.ok(projectedAudience?.mixComparison?.efficientMix);
    // Buy 5,000,000 scales by 6,500,000 / 5,000,000 = 1.3 -> Client 6,500,000 (never leaks raw 5,000,000 buy!)
    assert.equal(projectedAudience!.mixComparison!.efficientMix!.cost, 6_500_000);

    const svg = buildCostReachChartSvg({
      versionNumber: 2,
      versionStatus: 'sent',
      campaignName: 'Unilever Lagos Q1 Burst',
      agencyName: 'mediaReach OMD Lagos',
      clientName: 'Unilever West Africa',
      earliestHoldExpiresAt: '2026-12-13T18:00:00Z',
      agencyCommercial,
      audience,
    });
    assert.equal(svg.includes('<svg'), true);
    assert.equal(svg.includes('Recommended Mix (2f · -32%)'), true);
    assert.equal(svg.includes('Max-Reach (4f)'), true);
    assert.equal(svg.includes('NGN 6,500,000'), true);
    assert.equal(svg.includes('2,417,891'), false);
    assert.equal(svg.includes('secret 60-day payment concession'), false);
    assert.equal(svg.includes('Principal Margin'), false);
  });

  it('uses distinct per-face photos on a two-face Lagos unipole without swapping Face A and Face B (#1101)', () => {
    const sharedSiteId = '00000000-0000-4000-8000-000000000099';
    const faceAId = '00000000-0000-4000-8000-000000000191';
    const faceBId = '00000000-0000-4000-8000-000000000192';
    const agencyCommercial = computePlanCommercialSummary({
      currency: 'NGN',
      countryCode: 'NG',
      budgetAmount: 10_000_000,
      budgetBasis: 'media_and_production',
      commercialModel: 'transparent_fee',
      agencyFeePct: 15,
      vatPct: 7.5,
      arconVettingFee: 0,
      lines: [
        {
          siteId: sharedSiteId,
          faceId: faceAId,
          siteName: 'Third Mainland Approach Unipole',
          faceName: 'Face A',
          vendorName: 'Accra Outdoor Media',
          market: 'Lagos',
          format: 'static',
          illuminated: true,
          dimensions: '12×4m',
          facing: 'N',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 2_500_000,
          agencyBuyTotal: 2_500_000,
          clientMediaTotal: 2_500_000,
          productionCost: 150_000,
          permitMode: 'included',
          startDate: '2027-01-01',
          endDate: '2027-01-29',
          holdStatus: 'held',
          holdExpiresAt: '2026-12-13T18:00:00Z',
        },
        {
          siteId: sharedSiteId,
          faceId: faceBId,
          siteName: 'Third Mainland Approach Unipole',
          faceName: 'Face B',
          vendorName: 'Accra Outdoor Media',
          market: 'Lagos',
          format: 'static',
          illuminated: true,
          dimensions: '12×4m',
          facing: 'S',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 2_400_000,
          agencyBuyTotal: 2_400_000,
          clientMediaTotal: 2_400_000,
          productionCost: 150_000,
          permitMode: 'included',
          startDate: '2027-01-01',
          endDate: '2027-01-29',
          holdStatus: 'held',
          holdExpiresAt: '2026-12-13T18:00:00Z',
        },
      ],
    });

    const faceAPhoto = makePngWithDimensions(1600, 900); // landscape
    const faceBPhoto = makePngWithDimensions(900, 1200); // portrait -> distinct placement & media file

    const buf = buildPitchDeckPptx({
      versionNumber: 1,
      versionStatus: 'sent',
      lockedAtIso: '2026-12-10T10:00:00Z',
      campaignName: 'Two-Face Lagos Proof',
      agencyName: 'mediaReach OMD Lagos',
      clientName: 'Unilever West Africa',
      flightStart: '2027-01-01',
      flightEnd: '2027-01-29',
      earliestHoldExpiresAt: '2026-12-13T18:00:00Z',
      agencyCommercial,
      audience: null,
      facePhotos: {
        [faceAId]: { data: faceAPhoto, ext: 'png' },
        [faceBId]: { data: faceBPhoto, ext: 'png' },
      },
    });

    const entries = readZipEntries(buf);
    // Both distinct face media files embedded on slide 5
    assert.ok(entries['ppt/media/site-1-1.png']);
    assert.ok(entries['ppt/media/site-2-2.png']);
    const slide5 = entries['ppt/slides/slide5.xml'];
    const slide5Rels = entries['ppt/slides/_rels/slide5.xml.rels'];
    assert.equal(slide5Rels.includes('../media/site-1-1.png'), true);
    assert.equal(slide5Rels.includes('../media/site-2-2.png'), true);
    // Face A gets landscape cover crop; Face B gets portrait letterbox (cx="1687500")
    assert.equal(slide5.includes('<a:srcRect l="0" t="12963" r="0" b="12963"/>'), true);
    assert.equal(slide5.includes('cx="1687500" cy="2250000"'), true);
  });

  it('builds an Indicative Buying Intention & Strategy Pack directly from a working draft without holds or margin leakage', () => {
    const agencyCommercial = computePlanCommercialSummary({
      currency: 'NGN',
      countryCode: 'NG',
      budgetAmount: 20_000_000,
      budgetBasis: 'media_and_production',
      commercialModel: 'principal_margin',
      agencyFeePct: 0,
      vatPct: 7.5,
      arconVettingFee: 300_000,
      fxRef: 'NGN native',
      lines: [
        {
          siteId: 's-vi-1',
          faceId: 'f-vi-1',
          siteName: 'Ozumba Mbadiwe Avenue Digital LED',
          faceName: 'Face A',
          vendorName: 'Accra Outdoor Media',
          market: 'Lagos',
          format: 'digital_led',
          flightDays: 28,
          billingUnit: 'week',
          billingQuantity: 4,
          rateCardTotal: 8_000_000,
          agencyBuyTotal: 6_111_111,
          clientMediaTotal: 7_800_000,
          productionCost: 0,
          permitMode: 'included',
          startDate: '2026-12-11',
          endDate: '2027-01-08',
          holdStatus: 'not_held',
          holdExpiresAt: null,
          internalNote: 'SECRET_BUY_NOTE_NEVER_EXPORT',
        },
      ],
    });

    const buf = buildPitchDeckPptx({
      versionNumber: 0,
      versionStatus: 'indicative_draft',
      isIndicativeDraft: true,
      lockedAtIso: '2026-12-10T23:55:00Z',
      campaignName: 'Victoria Island Beer Launch',
      agencyName: 'mediaReach OMD Lagos',
      clientName: 'Incoming Beer Brand',
      strategySummary:
        'Concentrate 18+ adult evening reach along Victoria Island and Lekki-Epe commuter corridors.',
      flightStart: '2026-12-11',
      flightEnd: '2027-01-08',
      earliestHoldExpiresAt: null,
      agencyCommercial,
      audience: null,
    });

    const entries = readZipEntries(buf);
    const allXml = Object.entries(entries)
      .filter(([k]) => k.startsWith('ppt/slides/slide') && k.endsWith('.xml'))
      .map(([, v]) => v)
      .join('\n');

    assert.equal(allXml.includes('BUYING INTENTION'), true);
    assert.equal(allXml.includes('INDICATIVE BUYING INTENTION'), true);
    assert.equal(allXml.includes('Concentrate 18+ adult evening reach'), true);
    assert.equal(allXml.includes('Plan v0'), false);
    assert.equal(allXml.includes('6,111,111'), false);
    assert.equal(allXml.includes('SECRET_BUY_NOTE_NEVER_EXPORT'), false);
  });

  it('flags unpriced boards as Rate on request (excluded from totals/CPM) and surfaces conflicting availability (#1191)', () => {
    const agencyCommercial = computePlanCommercialSummary({
      currency: 'NGN',
      countryCode: 'NG',
      budgetAmount: 20_000_000,
      budgetBasis: 'media_and_production',
      commercialModel: 'transparent_fee',
      agencyFeePct: 15,
      vatPct: 7.5,
      arconVettingFee: 0,
      fxRef: 'NGN native',
      audience: { modeledOts: 2_000_000, reach1Plus: 500_000, reachNPlus: 200_000 },
      lines: [
        {
          siteId: 's-1',
          faceId: 'f-1',
          siteName: 'Ozumba Mbadiwe LED',
          faceName: 'Face A',
          vendorName: 'Accra Outdoor Media',
          market: 'Lagos',
          format: 'digital_led',
          flightDays: 28,
          billingUnit: 'week',
          billingQuantity: 4,
          rateCardTotal: 5_000_000,
          agencyBuyTotal: 5_000_000,
          startDate: '2026-12-11',
          endDate: '2027-01-08',
          holdStatus: 'not_held',
          availabilityLabel: 'Available',
        },
        {
          siteId: 's-2',
          faceId: 'f-2',
          siteName: 'Accra GHS Board Without NGN Card',
          faceName: 'Face A',
          vendorName: 'Accra Outdoor Media',
          market: 'Accra',
          format: 'static',
          flightDays: 28,
          billingUnit: 'month',
          billingQuantity: 1,
          rateCardTotal: 99_999, // ignored because rateOnRequest=true
          agencyBuyTotal: 99_999,
          startDate: '2026-12-11',
          endDate: '2027-01-08',
          holdStatus: 'unavailable',
          availabilityLabel: 'Held by another buyer',
          rateOnRequest: true,
        },
      ],
    });

    assert.equal(agencyCommercial.unpricedLineCount, 1);
    assert.equal(agencyCommercial.mediaSubtotal, 5_000_000);
    assert.equal(agencyCommercial.mediaCpm, null); // withheld so unpriced board doesn't understate CPM

    const pptxBuf = buildPitchDeckPptx({
      versionNumber: 0,
      versionStatus: 'indicative_draft',
      isIndicativeDraft: true,
      lockedAtIso: '2026-12-11T00:05:00Z',
      campaignName: 'VI Conflict & Unpriced Check',
      agencyName: 'mediaReach OMD Lagos',
      clientName: 'Unilever West Africa',
      flightStart: '2026-12-11',
      flightEnd: '2027-01-08',
      earliestHoldExpiresAt: null,
      agencyCommercial,
      audience: null,
    });
    const pptxXml = Object.entries(readZipEntries(pptxBuf))
      .filter(([k]) => k.startsWith('ppt/slides/slide') && k.endsWith('.xml'))
      .map(([, v]) => v)
      .join('\n');
    assert.equal(pptxXml.includes('Rate on request'), true);
    assert.equal(pptxXml.includes('1 board rate on request'), true);
    assert.equal(pptxXml.includes('Held by another buyer'), true);
    assert.equal(pptxXml.includes('1/2 Available · 1 unavailable'), true);
    assert.equal(pptxXml.includes('swap unavailable'), false);
    assert.equal(pptxXml.includes('99,999'), false);
  });
});
