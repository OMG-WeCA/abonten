import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ReportDefinitionEntity } from '../common/entities/report-definition.entity';
import { ReportRunEntity } from '../common/entities/report-run.entity';
import { StorageService } from '../common/storage.service';
import { buildCsvBuffer, buildExecutivePdf } from '../reporting/pdf-report.builder';
import { IDS } from './seed-ids';

function makeSeedStorage(): StorageService {
  const cfg = new ConfigService({
    s3: {
      endpoint: process.env.S3_ENDPOINT,
      bucket: process.env.S3_BUCKET ?? 'abonten',
      region: process.env.S3_REGION ?? 'us-east-1',
      accessKey: process.env.S3_ACCESS_KEY,
      secretKey: process.env.S3_SECRET_KEY,
    },
  });
  return new StorageService(cfg);
}

/**
 * Sample Slice 3 Reporting & Exports seed (SPEC.md §5.7, §6.5):
 * - 3 sample recurring ReportDefinitionEntity schedules (Agency, Partner, Brand Client)
 * - 2 completed ReportRunEntity exports persisted to object storage (1 executive PDF + 1 CSV)
 */
export async function seedReporting(ds: DataSource): Promise<void> {
  const defRepo = ds.getRepository(ReportDefinitionEntity);
  const runRepo = ds.getRepository(ReportRunEntity);
  const storage = makeSeedStorage();
  const now = new Date();
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  await defRepo.save([
    defRepo.create({
      id: IDS.reportDefinition.agencyWeeklyDelivery,
      ownerOrgId: IDS.org.mediareach,
      kind: 'campaign_delivery',
      schedule: '0 8 * * 1',
      lastRunAt: yesterday,
      parameters: {
        format: 'pdf',
        cadence: 'weekly',
        title: 'Weekly Campaign Delivery Digest — Unilever OMO (Sample)',
        campaignId: IDS.campaign.unileverLagosQ4,
        campaignName: 'Unilever OMO Lagos Q4 Burst (Sample)',
        recipients: ['chidi@mediareach.com', 'aisha@mediareach.com'],
      },
    }),
    defRepo.create({
      id: IDS.reportDefinition.partnerMonthlyUtilization,
      ownerOrgId: IDS.org.accraOutdoor,
      kind: 'partner_utilization',
      schedule: '0 8 1 * *',
      lastRunAt: yesterday,
      parameters: {
        format: 'csv',
        cadence: 'monthly',
        title: 'Monthly Inventory Utilization Statement — Accra Outdoor (Sample)',
        campaignId: null,
        campaignName: null,
        recipients: ['ama@accraoutdoor.com', 'kwame@accraoutdoor.com'],
      },
    }),
    defRepo.create({
      id: IDS.reportDefinition.clientWeeklyDelivery,
      ownerOrgId: IDS.org.unilever,
      kind: 'campaign_delivery',
      schedule: '0 8 * * 1',
      lastRunAt: yesterday,
      parameters: {
        format: 'pdf',
        cadence: 'weekly',
        title: 'Brand Executive Delivery Summary — OMO Q4 (Sample)',
        campaignId: IDS.campaign.unileverLagosQ4,
        campaignName: 'Unilever OMO Lagos Q4 Burst (Sample)',
        recipients: ['funke@unilever.com'],
      },
    }),
  ]);

  const samplePdf = buildExecutivePdf({
    title: 'Campaign Delivery Report: Unilever OMO Lagos Q4 Burst (Sample)',
    subtitle: 'Agency: mediaReach OMD Lagos | Brand Client: Unilever West Africa | SAMPLE SEED EXPORT',
    organizationName: 'mediaReach OMD Lagos',
    generatedAtIso: yesterday.toISOString(),
    kpis: [
      { label: 'POP Compliance', value: '66.7% (2/3)', sublabel: '1 intact | 1 lighting issue', accent: 'green' },
      { label: 'Confirmed Delivery', value: '1 / 3 Faces', sublabel: '1 held | 1 requested', accent: 'blue' },
      { label: 'Issued Spend', value: 'NGN 1,680,000', sublabel: 'VAT NGN 126,000', accent: 'red' },
      { label: 'Issue SLA Health', value: '1 Open | 0 Breached', sublabel: '0 resolved', accent: 'amber' },
    ],
    sectionTitle: 'Per-Face Delivery & Cost Reconciliation (Sample Seed)',
    columns: [
      { header: 'Site & Face', width: 150 },
      { header: 'City', width: 65 },
      { header: 'Booking', width: 65 },
      { header: 'Latest POP', width: 85 },
      { header: 'Rate / Issued', width: 95 },
      { header: 'Issues', width: 55 },
    ],
    rows: [
      ['IKO-001 - Ikorodu Road Mega (Face A)', 'Lagos', 'CONFIRMED', 'intact (38m)', 'NGN 1,680,000', '0 open'],
      ['LEK-002 - Lekki-Epe Expwy LED (Face A)', 'Lagos', 'HELD', 'lighting_issue (51m)', 'NGN 1,960,000', '1 open'],
      ['IKE-004 - Ikeja City Mall (Face A)', 'Lagos', 'REQUESTED', 'Awaiting Check', 'NGN 1,280,000', '0 open'],
    ],
    summaryLines: [
      'Sample seed report generated for preview — run Export PDF in /reports for live figures.',
      'All delivery counts derive strictly from verified bookings and immutable POP records (SPEC 5.7).',
    ],
  });

  const pdfRef = `reports/${IDS.reportRun.agencySamplePdf}.pdf`;
  await storage.store(pdfRef, samplePdf, 'application/pdf');

  const sampleCsv = buildCsvBuffer(
    ['Site Code', 'Site Name', 'City', 'Country', 'Status', 'Currency', 'Confirmed Revenue', 'Pipeline Revenue'],
    [
      ['IKO-001', 'Ikorodu Road Mega Billboard', 'Lagos', 'Nigeria', 'booked', 'NGN', 1680000, 0],
      ['LEK-002', 'Lekki-Epe Expressway LED', 'Lagos', 'Nigeria', 'booked', 'NGN', 0, 1960000],
      ['IKE-004', 'Ikeja City Mall Gantry', 'Lagos', 'Nigeria', 'requested', 'NGN', 0, 1280000],
      ['GRA-001', 'Graphic Road Billboard', 'Accra', 'Ghana', 'idle', 'GHS', 0, 0],
    ],
  );
  const csvRef = `reports/${IDS.reportRun.partnerSampleCsv}.csv`;
  await storage.store(csvRef, sampleCsv, 'text/csv; charset=utf-8');

  await runRepo.save([
    runRepo.create({
      id: IDS.reportRun.agencySamplePdf,
      definitionId: IDS.reportDefinition.agencyWeeklyDelivery,
      ownerOrgId: IDS.org.mediareach,
      outputRef: pdfRef,
      status: 'completed',
      startedAt: yesterday,
      finishedAt: yesterday,
      parameters: {
        kind: 'campaign_delivery',
        format: 'pdf',
        title: 'Campaign Delivery Report - Unilever OMO Lagos Q4 Burst (Sample)',
        fileName: 'unilever_omo_delivery_sample.pdf',
        byteSize: samplePdf.length,
        campaignId: IDS.campaign.unileverLagosQ4,
      },
    }),
    runRepo.create({
      id: IDS.reportRun.partnerSampleCsv,
      definitionId: IDS.reportDefinition.partnerMonthlyUtilization,
      ownerOrgId: IDS.org.accraOutdoor,
      outputRef: csvRef,
      status: 'completed',
      startedAt: yesterday,
      finishedAt: yesterday,
      parameters: {
        kind: 'partner_utilization',
        format: 'csv',
        title: 'Partner Inventory Utilization - Accra Outdoor Media (Sample)',
        fileName: 'accra_outdoor_utilization_sample.csv',
        byteSize: sampleCsv.length,
        campaignId: null,
      },
    }),
  ]);
}
