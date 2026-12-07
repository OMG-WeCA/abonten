import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DatabaseService } from '../common/database.service';
import { RedisService } from '../common/redis.service';
import { NotificationsService } from './notifications.service';

export interface AutomationRunSummary {
  expiredHolds: number;
  holdExpiryWarnings: number;
  activatedLiveBookings: number;
  completedBookings: number;
  slaAlertsSent: number;
  digestsDispatched: number;
  ranAt: string;
}

const AUTOMATION_INTERVAL_MS = 5 * 60 * 1000;
const LOCK_KEY = 'abonten:automation:slice4:lock';
const LOCK_TTL_SECONDS = 240;

@Injectable()
export class AutomationWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AutomationWorkerService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test' || process.env.DISABLE_AUTOMATION_WORKER === 'true') {
      return;
    }
    this.timer = setInterval(() => {
      void this.runCycle().catch((err) => {
        this.logger.warn(
          `Scheduled automation cycle failed: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      });
    }, AUTOMATION_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runCycle(force = false): Promise<AutomationRunSummary> {
    if (!force) {
      const acquired = await this.redis.instance
        .set(LOCK_KEY, String(Date.now()), 'EX', LOCK_TTL_SECONDS, 'NX')
        .catch(() => null);
      if (!acquired) {
        return {
          expiredHolds: 0,
          holdExpiryWarnings: 0,
          activatedLiveBookings: 0,
          completedBookings: 0,
          slaAlertsSent: 0,
          digestsDispatched: 0,
          ranAt: new Date().toISOString(),
        };
      }
    }

    const expiredHolds = await this.runHoldAutoExpiry();
    const holdExpiryWarnings = await this.runHoldExpiryWarnings();
    const { activated, completed } = await this.runFlightLifecycleTransitions();
    const slaAlertsSent = await this.runIssueSlaEscalations();
    const digestsDispatched = await this.runScheduledReportDigests();

    return {
      expiredHolds,
      holdExpiryWarnings,
      activatedLiveBookings: activated,
      completedBookings: completed,
      slaAlertsSent,
      digestsDispatched,
      ranAt: new Date().toISOString(),
    };
  }

  /** 1. Expire stale 48h partner holds, void draft quotes, write audit logs, and notify agency & partner. */
  private async runHoldAutoExpiry(): Promise<number> {
    const expired = await this.db.transaction(async (manager) => {
      const rows = await manager.query<
        Array<{
          id: string;
          campaignId: string | null;
          campaignName: string | null;
          agencyOrgId: string | null;
          partnerOrgId: string | null;
          siteName: string | null;
          faceLabel: string | null;
          campaignItemId: string | null;
        }>
      >(
        `WITH target AS (
           SELECT b.id,
                  c.id::text AS "campaignId",
                  c.name AS "campaignName",
                  c.organization_id::text AS "agencyOrgId",
                  s.organization_id::text AS "partnerOrgId",
                  s.name AS "siteName",
                  COALESCE(f.face_label, 'A') AS "faceLabel",
                  b.campaign_item_id::text AS "campaignItemId"
             FROM bookings b
             JOIN site_faces f ON f.id::text = b.face_id::text
             JOIN billboard_sites s ON s.id::text = f.site_id::text
             LEFT JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
             LEFT JOIN campaigns c ON c.id::text = ci.campaign_id
            WHERE b.status = 'held'
              AND b.hold_expires_at IS NOT NULL
              AND b.hold_expires_at <= now()
         )
         UPDATE bookings b
            SET status = 'cancelled',
                cancelled_reason = COALESCE(b.cancelled_reason, 'Hold expired automatically'),
                updated_at = now()
           FROM target t
          WHERE b.id = t.id
        RETURNING t.id::text AS id,
                  t."campaignId",
                  t."campaignName",
                  t."agencyOrgId",
                  t."partnerOrgId",
                  t."siteName",
                  t."faceLabel",
                  t."campaignItemId"`,
      );

      if (!rows.length) return [];

      const bookingIds = rows.map((r) => r.id);
      const itemIds = rows.map((r) => r.campaignItemId).filter((v): v is string => Boolean(v));
      if (itemIds.length) {
        await manager.query(
          `UPDATE campaign_items SET status = 'cancelled', updated_at = now()
            WHERE id::text = ANY($1::text[])`,
          [itemIds],
        );
      }
      await manager.query(
        `UPDATE quotes SET status = 'void', updated_at = now()
          WHERE booking_id::text = ANY($1::text[]) AND status <> 'void'`,
        [bookingIds],
      );

      for (const r of rows) {
        await manager.query(
          `INSERT INTO audit_logs (id, actor_user_id, actor_org_id, action, entity_type, entity_id, before, after, at)
           VALUES (gen_random_uuid(), NULL, $1, 'booking.hold_expired_auto', 'booking', $2, $3::jsonb, $4::jsonb, now())`,
          [
            r.partnerOrgId ?? r.agencyOrgId,
            r.id,
            JSON.stringify({ status: 'held' }),
            JSON.stringify({ status: 'cancelled', reason: 'Hold expired automatically' }),
          ],
        );
      }
      return rows;
    });

    for (const r of expired) {
      const label = `${r.siteName ?? 'Billboard'}${r.faceLabel ? ` (${r.faceLabel})` : ''}`;
      if (r.agencyOrgId) {
        await this.notifications.dispatchToOrganization({
          organizationId: r.agencyOrgId,
          category: 'booking',
          eventType: 'booking.hold_expired',
          severity: 'warning',
          title: {
            en: `Hold Expired — ${label}`,
            fr: `Option expirée — ${label}`,
          },
          body: {
            en: `The 48h hold for ${r.campaignName ?? 'your campaign'} expired automatically and inventory has returned to the marketplace.`,
            fr: `L’option de 48h pour ${r.campaignName ?? 'votre campagne'} a expiré automatiquement et la face est redevenue disponible.`,
          },
          deepLink: '/campaigns',
          entityType: 'booking',
          entityId: r.id,
        });
      }
      if (r.partnerOrgId) {
        await this.notifications.dispatchToOrganization({
          organizationId: r.partnerOrgId,
          category: 'booking',
          eventType: 'booking.hold_expired',
          severity: 'info',
          title: {
            en: `Expired Hold Released — ${label}`,
            fr: `Option expirée libérée — ${label}`,
          },
          body: {
            en: `An unconfirmed hold on ${label} expired and the face is now free for new bookings.`,
            fr: `Une option non confirmée sur ${label} a expiré et la face est à nouveau disponible.`,
          },
          deepLink: '/bookings',
          entityType: 'booking',
          entityId: r.id,
        });
      }
    }

    return expired.length;
  }

  /** 2. Warn agencies when an active hold is within 6 hours of expiring (deduped per booking). */
  private async runHoldExpiryWarnings(): Promise<number> {
    const expiring = await this.db.transaction(async (manager) => {
      return manager.query<
        Array<{
          id: string;
          agencyOrgId: string;
          campaignName: string | null;
          siteName: string | null;
          faceLabel: string | null;
          holdExpiresAt: Date;
        }>
      >(
        `SELECT b.id::text AS id,
                c.organization_id::text AS "agencyOrgId",
                c.name AS "campaignName",
                s.name AS "siteName",
                COALESCE(f.face_label, 'A') AS "faceLabel",
                b.hold_expires_at AS "holdExpiresAt"
           FROM bookings b
           JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
           JOIN campaigns c ON c.id::text = ci.campaign_id
           JOIN site_faces f ON f.id::text = b.face_id::text
           JOIN billboard_sites s ON s.id::text = f.site_id::text
          WHERE b.status = 'held'
            AND b.hold_expires_at IS NOT NULL
            AND b.hold_expires_at > now()
            AND b.hold_expires_at <= now() + interval '6 hours'
            AND NOT EXISTS (
              SELECT 1 FROM notifications n
               WHERE n.entity_id = b.id::text
                 AND n.event_type = 'booking.hold_expiring'
            )`,
      );
    });

    for (const r of expiring) {
      const label = `${r.siteName ?? 'Billboard'}${r.faceLabel ? ` (${r.faceLabel})` : ''}`;
      const deadline = new Date(r.holdExpiresAt).toUTCString();
      await this.notifications.dispatchToOrganization({
        organizationId: r.agencyOrgId,
        category: 'booking',
        eventType: 'booking.hold_expiring',
        severity: 'warning',
        title: {
          en: `Hold Expiring Soon — ${label}`,
          fr: `Option bientôt expirée — ${label}`,
        },
        body: {
          en: `Confirm your hold on ${label} for ${r.campaignName ?? 'your campaign'} before ${deadline} or the face will release automatically.`,
          fr: `Confirmez votre option sur ${label} pour ${r.campaignName ?? 'votre campagne'} avant le ${deadline} pour éviter sa libération automatique.`,
        },
        deepLink: '/campaigns',
        entityType: 'booking',
        entityId: r.id,
      });
    }

    return expiring.length;
  }

  /** 3. Auto-transition confirmed -> live on flight start and live -> completed after flight end. */
  private async runFlightLifecycleTransitions(): Promise<{ activated: number; completed: number }> {
    const result = await this.db.transaction(async (manager) => {
      const activated = await manager.query<
        Array<{
          id: string;
          campaignId: string | null;
          campaignName: string | null;
          agencyOrgId: string | null;
          partnerOrgId: string | null;
          siteName: string | null;
        }>
      >(
        `WITH target AS (
           SELECT b.id,
                  c.id::text AS "campaignId",
                  c.name AS "campaignName",
                  c.organization_id::text AS "agencyOrgId",
                  s.organization_id::text AS "partnerOrgId",
                  s.name AS "siteName"
             FROM bookings b
             JOIN site_faces f ON f.id::text = b.face_id::text
             JOIN billboard_sites s ON s.id::text = f.site_id::text
             LEFT JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
             LEFT JOIN campaigns c ON c.id::text = ci.campaign_id
            WHERE b.status = 'confirmed'
              AND b.start_date <= CURRENT_DATE
              AND b.end_date >= CURRENT_DATE
         )
         UPDATE bookings b
            SET status = 'live', updated_at = now()
           FROM target t
          WHERE b.id = t.id
        RETURNING t.id::text AS id,
                  t."campaignId",
                  t."campaignName",
                  t."agencyOrgId",
                  t."partnerOrgId",
                  t."siteName"`,
      );

      for (const row of activated) {
        if (row.campaignId) {
          await manager.query(
            `UPDATE campaigns SET status = 'live', updated_at = now()
              WHERE id::text = $1 AND status IN ('draft', 'planned', 'booked', 'confirmed')`,
            [row.campaignId],
          );
        }
        await manager.query(
          `INSERT INTO audit_logs (id, actor_user_id, actor_org_id, action, entity_type, entity_id, before, after, at)
           VALUES (gen_random_uuid(), NULL, $1, 'booking.auto_live', 'booking', $2, '{"status":"confirmed"}'::jsonb, '{"status":"live"}'::jsonb, now())`,
          [row.agencyOrgId ?? row.partnerOrgId, row.id],
        );
      }

      const completed = await manager.query<
        Array<{
          id: string;
          campaignId: string | null;
          campaignName: string | null;
          agencyOrgId: string | null;
          partnerOrgId: string | null;
          siteName: string | null;
        }>
      >(
        `WITH target AS (
           SELECT b.id,
                  c.id::text AS "campaignId",
                  c.name AS "campaignName",
                  c.organization_id::text AS "agencyOrgId",
                  s.organization_id::text AS "partnerOrgId",
                  s.name AS "siteName"
             FROM bookings b
             JOIN site_faces f ON f.id::text = b.face_id::text
             JOIN billboard_sites s ON s.id::text = f.site_id::text
             LEFT JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
             LEFT JOIN campaigns c ON c.id::text = ci.campaign_id
            WHERE b.status = 'live'
              AND b.end_date < CURRENT_DATE
         )
         UPDATE bookings b
            SET status = 'completed', updated_at = now()
           FROM target t
          WHERE b.id = t.id
        RETURNING t.id::text AS id,
                  t."campaignId",
                  t."campaignName",
                  t."agencyOrgId",
                  t."partnerOrgId",
                  t."siteName"`,
      );

      for (const row of completed) {
        if (row.campaignId) {
          await manager.query(
            `UPDATE campaigns c
                SET status = 'completed', updated_at = now()
              WHERE c.id::text = $1
                AND NOT EXISTS (
                  SELECT 1 FROM bookings b2
                  JOIN campaign_items ci2 ON ci2.id::text = b2.campaign_item_id
                   WHERE ci2.campaign_id::text = c.id::text
                     AND b2.status NOT IN ('completed', 'cancelled')
                )`,
            [row.campaignId],
          );
        }
        await manager.query(
          `INSERT INTO audit_logs (id, actor_user_id, actor_org_id, action, entity_type, entity_id, before, after, at)
           VALUES (gen_random_uuid(), NULL, $1, 'booking.auto_completed', 'booking', $2, '{"status":"live"}'::jsonb, '{"status":"completed"}'::jsonb, now())`,
          [row.agencyOrgId ?? row.partnerOrgId, row.id],
        );
      }

      return { activated, completed };
    });

    for (const r of result.activated) {
      if (r.agencyOrgId) {
        await this.notifications.dispatchToOrganization({
          organizationId: r.agencyOrgId,
          category: 'booking',
          eventType: 'booking.went_live',
          severity: 'success',
          title: {
            en: `Flight Now Live — ${r.siteName ?? 'Billboard'}`,
            fr: `Diffusion démarrée — ${r.siteName ?? 'Panneau'}`,
          },
          body: {
            en: `${r.campaignName ?? 'Your campaign'} is now in-flight on ${r.siteName ?? 'the booked face'}. Daily POP capture is active.`,
            fr: `${r.campaignName ?? 'Votre campagne'} est désormais en diffusion sur ${r.siteName ?? 'la face réservée'}. Le suivi POP quotidien est actif.`,
          },
          deepLink: '/monitoring',
          entityType: 'booking',
          entityId: r.id,
        });
      }
    }

    return { activated: result.activated.length, completed: result.completed.length };
  }

  /** 4. Alert approaching (<= 4h) and breached open issue SLAs (deduped per issue + state). */
  private async runIssueSlaEscalations(): Promise<number> {
    const issues = await this.db.transaction(async (manager) => {
      return manager.query<
        Array<{
          id: string;
          summary: string;
          severity: string;
          dueAt: Date;
          breached: boolean;
          agencyOrgId: string | null;
          clientOrgId: string | null;
          partnerOrgId: string | null;
          siteName: string | null;
        }>
      >(
        `SELECT i.id::text AS id,
                i.summary AS summary,
                i.severity AS severity,
                i.due_at AS "dueAt",
                (i.due_at <= now()) AS breached,
                c.organization_id::text AS "agencyOrgId",
                c.client_org_id::text AS "clientOrgId",
                COALESCE(s.organization_id::text, i.owner_org_id::text) AS "partnerOrgId",
                s.name AS "siteName"
           FROM issues i
           LEFT JOIN campaigns c ON c.id::text = i.campaign_id::text
           LEFT JOIN bookings b ON b.id::text = i.booking_id::text
           LEFT JOIN site_faces f ON f.id::text = b.face_id::text
           LEFT JOIN billboard_sites s ON s.id::text = f.site_id::text
          WHERE i.status IN ('open', 'acknowledged', 'in_progress')
            AND i.due_at IS NOT NULL
            AND i.due_at <= now() + interval '4 hours'`,
      );
    });

    let sent = 0;
    for (const issue of issues) {
      const eventType = issue.breached ? 'sla.issue_breached' : 'sla.issue_approaching';
      const alreadySent = await this.db.transaction(async (manager) => {
        const rows = await manager.query<Array<{ id: string }>>(
          `SELECT id FROM notifications WHERE entity_id = $1 AND event_type = $2 LIMIT 1`,
          [issue.id, eventType],
        );
        return rows.length > 0;
      });
      if (alreadySent) continue;

      const orgIds = Array.from(
        new Set(
          [issue.agencyOrgId, issue.partnerOrgId, issue.clientOrgId].filter((v): v is string =>
            Boolean(v),
          ),
        ),
      );
      const dueStr = new Date(issue.dueAt).toUTCString();
      for (const orgId of orgIds) {
        await this.notifications.dispatchToOrganization({
          organizationId: orgId,
          category: 'sla',
          eventType,
          severity: issue.breached ? 'critical' : 'warning',
          title: issue.breached
            ? {
                en: `SLA Breached — ${issue.siteName ?? issue.summary.slice(0, 80)}`,
                fr: `SLA dépassé — ${issue.siteName ?? issue.summary.slice(0, 80)}`,
              }
            : {
                en: `SLA Approaching (<4h) — ${issue.siteName ?? issue.summary.slice(0, 80)}`,
                fr: `SLA imminent (<4h) — ${issue.siteName ?? issue.summary.slice(0, 80)}`,
              },
          body: {
            en: `Issue "${issue.summary}" (${issue.severity}) has SLA deadline ${dueStr}. Review and resolve in Live Monitoring.`,
            fr: `L’incident « ${issue.summary} » (${issue.severity}) a une échéance SLA au ${dueStr}. Vérifiez et résolvez dans Suivi Live.`,
          },
          deepLink: '/monitoring',
          entityType: 'issue',
          entityId: issue.id,
        });
        sent += 1;
      }
    }
    return sent;
  }

  /** 5. Dispatch due scheduled ReportDefinitionEntity weekly/monthly/daily digests. */
  private async runScheduledReportDigests(): Promise<number> {
    const due = await this.db.transaction(async (manager) => {
      return manager.query<
        Array<{
          id: string;
          ownerOrgId: string;
          kind: string;
          schedule: string;
          parameters: Record<string, unknown> | null;
        }>
      >(
        `SELECT id::text AS id,
                owner_org_id::text AS "ownerOrgId",
                kind,
                schedule,
                parameters
           FROM report_definitions
          WHERE owner_org_id IS NOT NULL
            AND schedule IN ('daily', 'weekly', 'monthly')
            AND (
              last_run_at IS NULL
              OR (schedule = 'daily' AND last_run_at <= now() - interval '24 hours')
              OR (schedule = 'weekly' AND last_run_at <= now() - interval '7 days')
              OR (schedule = 'monthly' AND last_run_at <= now() - interval '30 days')
            )`,
      );
    });

    let dispatched = 0;
    for (const def of due) {
      await this.db.transaction(async (manager) => {
        await manager.query(
          `UPDATE report_definitions SET last_run_at = now(), updated_at = now() WHERE id::text = $1`,
          [def.id],
        );
      });

      const format =
        typeof def.parameters?.format === 'string' ? def.parameters.format.toUpperCase() : 'PDF';
      await this.notifications.dispatchToOrganization({
        organizationId: def.ownerOrgId,
        category: 'report',
        eventType: 'report.digest_dispatched',
        severity: 'info',
        title: {
          en: `Scheduled ${def.schedule} ${def.kind.replace(/_/g, ' ')} digest ready`,
          fr: `Synthèse ${def.schedule} (${def.kind.replace(/_/g, ' ')}) disponible`,
        },
        body: {
          en: `Your recurring ${def.schedule} ${format} executive report digest has been generated and is ready to download in Reports.`,
          fr: `Votre synthèse périodique (${def.schedule}, ${format}) a été générée et est prête au téléchargement dans Rapports.`,
        },
        deepLink: '/reports',
        entityType: 'report_definition',
        entityId: def.id,
      });
      dispatched += 1;
    }

    return dispatched;
  }
}
