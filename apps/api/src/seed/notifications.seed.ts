import type { DataSource } from 'typeorm';
import { NotificationEntity } from '../common/entities/notification.entity';
import { IDS } from './seed-ids';

const NOTIF_IDS = {
  agencyHoldExpiring: 'f4000001-0000-4000-8000-000000000001',
  agencyQuoteIssued: 'f4000001-0000-4000-8000-000000000002',
  agencyPopException: 'f4000001-0000-4000-8000-000000000003',
  agencyDigestReady: 'f4000001-0000-4000-8000-000000000004',
  partnerNewRequest: 'f4000002-0000-4000-8000-000000000001',
  partnerSlaIssue: 'f4000002-0000-4000-8000-000000000002',
  clientPopAlert: 'f4000003-0000-4000-8000-000000000001',
  clientWeeklyDigest: 'f4000003-0000-4000-8000-000000000002',
} as const;

export async function seedNotifications(ds: DataSource): Promise<void> {
  const repo = ds.getRepository(NotificationEntity);
  const now = Date.now();
  const minsAgo = (m: number) => new Date(now - m * 60_000);

  const records: Array<Partial<NotificationEntity>> = [
    // Agency (mediaReach OMD Lagos — Chidi)
    {
      id: NOTIF_IDS.agencyPopException,
      organizationId: IDS.org.mediareach,
      userId: IDS.user.chidi,
      category: 'sla',
      eventType: 'sla.issue_opened',
      severity: 'critical',
      title: 'Non-intact POP & SLA issue — Lekki-Epe Expressway',
      body: 'Field capture flagged a lighting issue on a live face. 24h partner SLA clock is running.',
      deepLink: '/monitoring',
      entityType: 'issue',
      readAt: null,
      createdAt: minsAgo(14),
    },
    {
      id: NOTIF_IDS.agencyHoldExpiring,
      organizationId: IDS.org.mediareach,
      userId: IDS.user.chidi,
      category: 'booking',
      eventType: 'booking.held',
      severity: 'warning',
      title: '48h hold granted — Victoria Island Unipole',
      body: 'Accra Outdoor Media granted a 48h FX-locked hold. Confirm before expiry to lock inventory.',
      deepLink: '/campaigns',
      entityType: 'booking',
      readAt: null,
      createdAt: minsAgo(45),
    },
    {
      id: NOTIF_IDS.agencyQuoteIssued,
      organizationId: IDS.org.mediareach,
      userId: IDS.user.chidi,
      category: 'booking',
      eventType: 'booking.confirmed',
      severity: 'success',
      title: 'Booking confirmed & FX-locked quote issued',
      body: 'Your Lagos Q4 campaign flight is confirmed with an issued quote ready to download as PDF.',
      deepLink: '/campaigns',
      entityType: 'booking',
      readAt: null,
      createdAt: minsAgo(125),
    },
    {
      id: NOTIF_IDS.agencyDigestReady,
      organizationId: IDS.org.mediareach,
      userId: IDS.user.chidi,
      category: 'report',
      eventType: 'report.digest_dispatched',
      severity: 'info',
      title: 'Weekly campaign delivery digest ready',
      body: 'Executive delivery PDF & CSV summary for active Lagos flights is ready in Reports.',
      deepLink: '/reports',
      entityType: 'report_definition',
      readAt: minsAgo(60),
      createdAt: minsAgo(360),
    },

    // Media Partner (Accra Outdoor Media — Ama)
    {
      id: NOTIF_IDS.partnerNewRequest,
      organizationId: IDS.org.accraOutdoor,
      userId: IDS.user.ama,
      category: 'booking',
      eventType: 'booking.requested',
      severity: 'info',
      title: 'New booking request from mediaReach OMD Lagos',
      body: 'An agency submitted a campaign request for your listed faces. Review dates and grant a 48h hold or confirm.',
      deepLink: '/bookings',
      entityType: 'booking',
      readAt: null,
      createdAt: minsAgo(22),
    },
    {
      id: NOTIF_IDS.partnerSlaIssue,
      organizationId: IDS.org.accraOutdoor,
      userId: IDS.user.ama,
      category: 'sla',
      eventType: 'sla.issue_opened',
      severity: 'warning',
      title: 'Action required — Open POP exception SLA',
      body: 'A non-intact POP check opened an operational issue assigned to your team. Acknowledge and update status.',
      deepLink: '/monitoring',
      entityType: 'issue',
      readAt: null,
      createdAt: minsAgo(90),
    },

    // Brand Client (Unilever West Africa — Funke)
    {
      id: NOTIF_IDS.clientPopAlert,
      organizationId: IDS.org.unilever,
      userId: IDS.user.funke,
      category: 'pop',
      eventType: 'pop.non_intact',
      severity: 'critical',
      title: 'POP exception logged on active brand flight',
      body: 'A daily site inspection flagged a condition exception. Media partner remediation is being tracked live.',
      deepLink: '/monitoring',
      entityType: 'issue',
      readAt: null,
      createdAt: minsAgo(18),
    },
    {
      id: NOTIF_IDS.clientWeeklyDigest,
      organizationId: IDS.org.unilever,
      userId: IDS.user.funke,
      category: 'report',
      eventType: 'report.digest_dispatched',
      severity: 'info',
      title: 'Weekly brand monitoring digest ready',
      body: 'Latest POP compliance and campaign delivery summary is available in Reports.',
      deepLink: '/reports',
      entityType: 'report_definition',
      readAt: minsAgo(40),
      createdAt: minsAgo(300),
    },
  ];

  for (const row of records) {
    await repo.save(repo.create(row));
  }
}
