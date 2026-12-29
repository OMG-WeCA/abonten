import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EntityManager } from 'typeorm';
import { DatabaseService } from '../common/database.service';
import { MailService } from '../common/mail.service';
import { type EmailLocale, renderNotificationEmail } from '../common/notification-email';
import { NotificationEntity } from '../common/entities/notification.entity';
import { NotificationPreferenceEntity } from '../common/entities/notification-preference.entity';

export type NotificationCategory = 'booking' | 'pop' | 'sla' | 'report' | 'creative';
export type NotificationSeverity = 'info' | 'success' | 'warning' | 'critical';
export type DigestCadence = 'daily' | 'weekly' | 'off';

export interface NotificationActor {
  userId: string;
  organizationId: string;
}

export interface NotificationDto {
  id: string;
  organizationId: string;
  userId: string;
  category: NotificationCategory;
  eventType: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  deepLink: string | null;
  entityType: string | null;
  entityId: string | null;
  metadata: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationListResponse {
  items: NotificationDto[];
  unreadCount: number;
  total: number;
}

export interface NotificationPreferencesDto {
  bookingInApp: boolean;
  bookingEmail: boolean;
  popInApp: boolean;
  popEmail: boolean;
  slaInApp: boolean;
  slaEmail: boolean;
  reportInApp: boolean;
  reportEmail: boolean;
  creativeInApp: boolean;
  creativeEmail: boolean;
  digestCadence: DigestCadence;
  emailLocale: EmailLocale | null;
}

export interface UpdateNotificationPreferencesInput {
  bookingInApp?: boolean;
  bookingEmail?: boolean;
  popInApp?: boolean;
  popEmail?: boolean;
  slaInApp?: boolean;
  slaEmail?: boolean;
  reportInApp?: boolean;
  reportEmail?: boolean;
  creativeInApp?: boolean;
  creativeEmail?: boolean;
  digestCadence?: DigestCadence;
  emailLocale?: EmailLocale | null;
}

export interface LocalizedText {
  en: string;
  fr: string;
}

export interface DispatchNotificationInput {
  organizationId: string;
  category: NotificationCategory;
  eventType: string;
  severity?: NotificationSeverity;
  title: LocalizedText;
  body: LocalizedText;
  deepLink?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
  emailDetails?: {
    en: { label: string; value: string }[];
    fr: { label: string; value: string }[];
  };
  emailActionLabel?: LocalizedText;
  /** Optional explicit user IDs; when omitted, sends to all active members of the org. */
  targetUserIds?: string[];
  /** Exclude triggering actor when notifying peers. */
  excludeUserId?: string;
}

const DEFAULT_PREFS: NotificationPreferencesDto = {
  bookingInApp: true,
  bookingEmail: true,
  popInApp: true,
  popEmail: true,
  slaInApp: true,
  slaEmail: true,
  reportInApp: true,
  reportEmail: true,
  creativeInApp: true,
  creativeEmail: true,
  digestCadence: 'weekly',
  emailLocale: null,
};

const VALID_CATEGORIES = new Set<string>(['booking', 'pop', 'sla', 'report', 'creative']);
const VALID_CADENCES = new Set<string>(['daily', 'weekly', 'off']);

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly webOrigin: string;

  constructor(
    private readonly db: DatabaseService,
    private readonly mail: MailService,
    cfg: ConfigService,
  ) {
    const configured =
      cfg.get<string>('web.baseUrl') ??
      process.env.WEB_BASE_URL ??
      'https://abonten.net';
    const basePath = (cfg.get<string>('web.basePath') ?? process.env.NEXT_PUBLIC_BASE_PATH ?? '')
      .trim()
      .replace(/\/+$/, '');
    const normalizedBase = configured.replace(/\/+$/, '');
    this.webOrigin =
      basePath && !normalizedBase.endsWith(basePath)
        ? `${normalizedBase}${basePath.startsWith('/') ? '' : '/'}${basePath}`
        : normalizedBase;
  }

  private async assertOrgMembership(manager: EntityManager, actor: NotificationActor): Promise<void> {
    if (!actor.organizationId) {
      throw new ForbiddenException('An active organization context is required.');
    }
    const rows = await manager.query<{ id: string }[]>(
      `SELECT id FROM memberships
        WHERE user_id::text = $1
          AND organization_id::text = $2
          AND status = 'active'
        LIMIT 1`,
      [actor.userId, actor.organizationId],
    );
    if (!rows.length) {
      throw new ForbiddenException('You do not have active membership in this organization.');
    }
  }

  private mapRow(row: NotificationEntity): NotificationDto {
    return {
      id: row.id,
      organizationId: row.organizationId,
      userId: row.userId,
      category: (VALID_CATEGORIES.has(row.category) ? row.category : 'booking') as NotificationCategory,
      eventType: row.eventType,
      severity: (['info', 'success', 'warning', 'critical'].includes(row.severity)
        ? row.severity
        : 'info') as NotificationSeverity,
      title: row.title,
      body: row.body,
      deepLink: row.deepLink ?? null,
      entityType: row.entityType ?? null,
      entityId: row.entityId ?? null,
      metadata: row.metadata ?? null,
      readAt: row.readAt ? row.readAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private mapPrefs(row: NotificationPreferenceEntity | null): NotificationPreferencesDto {
    if (!row) return { ...DEFAULT_PREFS };
    return {
      bookingInApp: row.bookingInApp,
      bookingEmail: row.bookingEmail,
      popInApp: row.popInApp,
      popEmail: row.popEmail,
      slaInApp: row.slaInApp,
      slaEmail: row.slaEmail,
      reportInApp: row.reportInApp,
      reportEmail: row.reportEmail,
      creativeInApp: row.creativeInApp,
      creativeEmail: row.creativeEmail,
      digestCadence: (VALID_CADENCES.has(row.digestCadence)
        ? row.digestCadence
        : 'weekly') as DigestCadence,
      emailLocale: row.emailLocale === 'fr' ? 'fr' : row.emailLocale === 'en' ? 'en' : null,
    };
  }

  async listNotifications(
    actor: NotificationActor,
    options?: { category?: string; unreadOnly?: boolean; limit?: number },
  ): Promise<NotificationListResponse> {
    const limit = Math.min(100, Math.max(1, Number(options?.limit) || 40));
    const category = options?.category && VALID_CATEGORIES.has(options.category)
      ? options.category
      : undefined;
    const unreadOnly = Boolean(options?.unreadOnly);

    return this.db.transaction(async (manager) => {
      await this.assertOrgMembership(manager, actor);

      const whereParts = ['organization_id = $1', 'user_id = $2'];
      const params: unknown[] = [actor.organizationId, actor.userId];
      if (category) {
        params.push(category);
        whereParts.push(`category = $${params.length}`);
      }
      if (unreadOnly) {
        whereParts.push('read_at IS NULL');
      }
      const whereSql = whereParts.join(' AND ');

      const rows = await manager.query<
        Array<{
          id: string;
          organization_id: string;
          user_id: string;
          category: string;
          event_type: string;
          severity: string;
          title: string;
          body: string;
          deep_link: string | null;
          entity_type: string | null;
          entity_id: string | null;
          metadata: Record<string, unknown> | null;
          read_at: Date | null;
          created_at: Date;
        }>
      >(
        `SELECT id, organization_id, user_id, category, event_type, severity,
                title, body, deep_link, entity_type, entity_id, metadata, read_at, created_at
           FROM notifications
          WHERE ${whereSql}
          ORDER BY created_at DESC
          LIMIT $${params.length + 1}`,
        [...params, limit],
      );

      const counts = await manager.query<Array<{ unread: string; total: string }>>(
        `SELECT
           COUNT(*) FILTER (WHERE read_at IS NULL)::text AS unread,
           COUNT(*)::text AS total
         FROM notifications
         WHERE organization_id = $1 AND user_id = $2`,
        [actor.organizationId, actor.userId],
      );

      return {
        items: rows.map((r) => ({
          id: r.id,
          organizationId: r.organization_id,
          userId: r.user_id,
          category: (VALID_CATEGORIES.has(r.category) ? r.category : 'booking') as NotificationCategory,
          eventType: r.event_type,
          severity: (['info', 'success', 'warning', 'critical'].includes(r.severity)
            ? r.severity
            : 'info') as NotificationSeverity,
          title: r.title,
          body: r.body,
          deepLink: r.deep_link,
          entityType: r.entity_type,
          entityId: r.entity_id,
          metadata: r.metadata,
          readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
          createdAt: new Date(r.created_at).toISOString(),
        })),
        unreadCount: Number(counts[0]?.unread ?? 0),
        total: Number(counts[0]?.total ?? 0),
      };
    });
  }

  async markRead(actor: NotificationActor, id: string): Promise<NotificationDto> {
    return this.db.transaction(async (manager) => {
      await this.assertOrgMembership(manager, actor);
      const repo = manager.getRepository(NotificationEntity);
      const existing = await repo.findOne({
        where: { id, organizationId: actor.organizationId, userId: actor.userId },
      });
      if (!existing) {
        throw new NotFoundException('Notification not found.');
      }
      if (!existing.readAt) {
        existing.readAt = new Date();
        await repo.save(existing);
      }
      return this.mapRow(existing);
    });
  }

  async markAllRead(actor: NotificationActor): Promise<{ updated: number }> {
    return this.db.transaction(async (manager) => {
      await this.assertOrgMembership(manager, actor);
      const updated = await manager.query<Array<{ id: string }>>(
        `UPDATE notifications
            SET read_at = now()
          WHERE organization_id = $1
            AND user_id = $2
            AND read_at IS NULL
        RETURNING id`,
        [actor.organizationId, actor.userId],
      );
      return { updated: updated.length };
    });
  }

  async getPreferences(actor: NotificationActor): Promise<NotificationPreferencesDto> {
    return this.db.transaction(async (manager) => {
      await this.assertOrgMembership(manager, actor);
      const repo = manager.getRepository(NotificationPreferenceEntity);
      const existing = await repo.findOne({
        where: { organizationId: actor.organizationId, userId: actor.userId },
      });
      return this.mapPrefs(existing);
    });
  }

  async updatePreferences(
    actor: NotificationActor,
    input: UpdateNotificationPreferencesInput,
  ): Promise<NotificationPreferencesDto> {
    if (input.digestCadence !== undefined && !VALID_CADENCES.has(input.digestCadence)) {
      throw new BadRequestException('Invalid digestCadence; choose daily, weekly, or off.');
    }
    if (
      input.emailLocale !== undefined &&
      input.emailLocale !== null &&
      input.emailLocale !== 'en' &&
      input.emailLocale !== 'fr'
    ) {
      throw new BadRequestException('Invalid emailLocale; choose en, fr, or null.');
    }

    return this.db.transaction(async (manager) => {
      await this.assertOrgMembership(manager, actor);
      const repo = manager.getRepository(NotificationPreferenceEntity);
      let row = await repo.findOne({
        where: { organizationId: actor.organizationId, userId: actor.userId },
      });
      if (!row) {
        row = repo.create({
          organizationId: actor.organizationId,
          userId: actor.userId,
          ...DEFAULT_PREFS,
        });
      }
      if (typeof input.bookingInApp === 'boolean') row.bookingInApp = input.bookingInApp;
      if (typeof input.bookingEmail === 'boolean') row.bookingEmail = input.bookingEmail;
      if (typeof input.popInApp === 'boolean') row.popInApp = input.popInApp;
      if (typeof input.popEmail === 'boolean') row.popEmail = input.popEmail;
      if (typeof input.slaInApp === 'boolean') row.slaInApp = input.slaInApp;
      if (typeof input.slaEmail === 'boolean') row.slaEmail = input.slaEmail;
      if (typeof input.reportInApp === 'boolean') row.reportInApp = input.reportInApp;
      if (typeof input.reportEmail === 'boolean') row.reportEmail = input.reportEmail;
      if (typeof input.creativeInApp === 'boolean') row.creativeInApp = input.creativeInApp;
      if (typeof input.creativeEmail === 'boolean') row.creativeEmail = input.creativeEmail;
      if (input.digestCadence !== undefined) row.digestCadence = input.digestCadence;
      if (input.emailLocale !== undefined) row.emailLocale = input.emailLocale;
      const saved = await repo.save(row);
      return this.mapPrefs(saved);
    });
  }

  private isChannelEnabled(
    prefs: NotificationPreferencesDto,
    category: NotificationCategory,
    channel: 'inApp' | 'email',
  ): boolean {
    const key = `${category}${channel === 'inApp' ? 'InApp' : 'Email'}` as keyof NotificationPreferencesDto;
    const val = prefs[key];
    return typeof val === 'boolean' ? val : true;
  }

  /**
   * Dispatch in-app notifications and localized EN/FR transactional emails to members of an org.
   * Email delivery failures are logged and swallowed so commercial workflows never roll back.
   */
  async dispatchToOrganization(
    input: DispatchNotificationInput,
  ): Promise<{ created: number; emailed: number }> {
    const severity: NotificationSeverity = input.severity ?? 'info';
    const emailTasks: Array<{ to: string; subject: string; html: string; text: string }> = [];
    let created = 0;

    try {
      await this.db.transaction(async (manager) => {
        const members = await manager.query<
          Array<{
            userId: string;
            email: string;
            userLocale: string | null;
            orgLocale: string | null;
            orgName: string;
          }>
        >(
          `SELECT u.id::text AS "userId",
                  u.email AS email,
                  u.locale AS "userLocale",
                  o.default_locale AS "orgLocale",
                  o.name AS "orgName"
             FROM memberships m
             JOIN users u ON u.id::text = m.user_id::text
             JOIN organizations o ON o.id::text = m.organization_id::text
            WHERE m.organization_id::text = $1
              AND m.status = 'active'
              AND u.status = 'active'`,
          [input.organizationId],
        );

        const filtered = members.filter((m) => {
          if (input.excludeUserId && m.userId === input.excludeUserId) return false;
          if (input.targetUserIds?.length && !input.targetUserIds.includes(m.userId)) return false;
          return true;
        });

        if (!filtered.length) return;

        const prefRepo = manager.getRepository(NotificationPreferenceEntity);
        const notifRepo = manager.getRepository(NotificationEntity);
        const prefRows = await prefRepo.find({ where: { organizationId: input.organizationId } });
        const prefMap = new Map(prefRows.map((p) => [p.userId, this.mapPrefs(p)]));

        for (const recipient of filtered) {
          const prefs = prefMap.get(recipient.userId) ?? DEFAULT_PREFS;
          const locale: EmailLocale =
            prefs.emailLocale === 'fr' ||
            (!prefs.emailLocale &&
              (recipient.userLocale === 'fr' || recipient.orgLocale === 'fr'))
              ? 'fr'
              : 'en';

          const title = input.title[locale];
          const body = input.body[locale];

          if (this.isChannelEnabled(prefs, input.category, 'inApp')) {
            await notifRepo.save(
              notifRepo.create({
                organizationId: input.organizationId,
                userId: recipient.userId,
                category: input.category,
                eventType: input.eventType,
                severity,
                title,
                body,
                deepLink: input.deepLink ?? null,
                entityType: input.entityType ?? null,
                entityId: input.entityId ?? null,
                metadata: input.metadata ?? null,
              }),
            );
            created += 1;
          }

          if (this.isChannelEnabled(prefs, input.category, 'email') && recipient.email) {
            const actionUrl = input.deepLink
              ? `${this.webOrigin}${input.deepLink.startsWith('/') ? '' : '/'}${input.deepLink}`
              : `${this.webOrigin}/notifications`;
            const actionLabel =
              input.emailActionLabel?.[locale] ??
              (locale === 'fr' ? 'Ouvrir dans Abonten' : 'Open in Abonten');
            const rendered = renderNotificationEmail({
              locale,
              subject: `[Abonten] ${title}`,
              preheader: body.slice(0, 120),
              title,
              paragraphs: [body],
              details: input.emailDetails?.[locale],
              action: { label: actionLabel, url: actionUrl },
              note:
                locale === 'fr'
                  ? `Espace de travail : ${recipient.orgName}. Vous pouvez ajuster vos préférences dans Paramètres.`
                  : `Workspace: ${recipient.orgName}. You can adjust notification preferences anytime in Settings.`,
            });
            emailTasks.push({ to: recipient.email, ...rendered });
          }
        }
      });
    } catch (err) {
      this.logger.warn(
        `Failed to record notifications (${input.eventType}): ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }

    let emailed = 0;
    for (const task of emailTasks) {
      try {
        await this.mail.send(task.to, task.subject, task.html, task.text);
        emailed += 1;
      } catch {
        // MailService already logs failure without leaking recipient addresses.
      }
    }

    return { created, emailed };
  }
}
