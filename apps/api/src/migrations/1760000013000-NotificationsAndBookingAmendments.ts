import type { MigrationInterface, QueryRunner } from 'typeorm';

export class NotificationsAndBookingAmendments1760000013000 implements MigrationInterface {
  name = 'NotificationsAndBookingAmendments1760000013000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id varchar(64) NOT NULL,
        user_id varchar(64) NOT NULL,
        category varchar(32) NOT NULL,
        event_type varchar(64) NOT NULL,
        severity varchar(16) NOT NULL DEFAULT 'info',
        title varchar(220) NOT NULL,
        body text NOT NULL,
        deep_link varchar(320),
        entity_type varchar(64),
        entity_id varchar(64),
        metadata jsonb,
        read_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS notifications_org_user_created_idx
        ON notifications (organization_id, user_id, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS notifications_org_user_unread_idx
        ON notifications (organization_id, user_id)
        WHERE read_at IS NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS notification_preferences (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id varchar(64) NOT NULL,
        user_id varchar(64) NOT NULL,
        booking_in_app boolean NOT NULL DEFAULT true,
        booking_email boolean NOT NULL DEFAULT true,
        pop_in_app boolean NOT NULL DEFAULT true,
        pop_email boolean NOT NULL DEFAULT true,
        sla_in_app boolean NOT NULL DEFAULT true,
        sla_email boolean NOT NULL DEFAULT true,
        report_in_app boolean NOT NULL DEFAULT true,
        report_email boolean NOT NULL DEFAULT true,
        creative_in_app boolean NOT NULL DEFAULT true,
        creative_email boolean NOT NULL DEFAULT true,
        digest_cadence varchar(16) NOT NULL DEFAULT 'weekly',
        email_locale varchar(8),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS notification_preferences_org_user_uniq
        ON notification_preferences (organization_id, user_id)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS booking_amendments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        booking_id varchar(64) NOT NULL,
        campaign_id varchar(64),
        organization_id varchar(64) NOT NULL,
        requested_by_user_id varchar(64) NOT NULL,
        approved_by_user_id varchar(64),
        amendment_type varchar(32) NOT NULL,
        status varchar(24) NOT NULL DEFAULT 'applied',
        reason text NOT NULL,
        previous_face_id varchar(64) NOT NULL,
        new_face_id varchar(64) NOT NULL,
        previous_start_date date NOT NULL,
        new_start_date date NOT NULL,
        previous_end_date date NOT NULL,
        new_end_date date NOT NULL,
        previous_total numeric(14, 2),
        new_total numeric(14, 2),
        currency varchar(12),
        fx_rate_ref numeric(12, 4),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS booking_amendments_booking_created_idx
        ON booking_amendments (booking_id, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS booking_amendments_campaign_idx
        ON booking_amendments (campaign_id)
    `);

    await queryRunner.query(`
      ALTER TABLE creatives
        ADD COLUMN IF NOT EXISTS storage_ref varchar(500),
        ADD COLUMN IF NOT EXISTS mime_type varchar(120),
        ADD COLUMN IF NOT EXISTS file_size_bytes integer,
        ADD COLUMN IF NOT EXISTS review_notes text,
        ADD COLUMN IF NOT EXISTS reviewed_by_user_id varchar(64),
        ADD COLUMN IF NOT EXISTS reviewed_at timestamptz
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE creatives
        DROP COLUMN IF EXISTS reviewed_at,
        DROP COLUMN IF EXISTS reviewed_by_user_id,
        DROP COLUMN IF EXISTS review_notes,
        DROP COLUMN IF EXISTS file_size_bytes,
        DROP COLUMN IF EXISTS mime_type,
        DROP COLUMN IF EXISTS storage_ref
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS booking_amendments_campaign_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS booking_amendments_booking_created_idx`);
    await queryRunner.query(`DROP TABLE IF EXISTS booking_amendments`);
    await queryRunner.query(`DROP INDEX IF EXISTS notification_preferences_org_user_uniq`);
    await queryRunner.query(`DROP TABLE IF EXISTS notification_preferences`);
    await queryRunner.query(`DROP INDEX IF EXISTS notifications_org_user_unread_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS notifications_org_user_created_idx`);
    await queryRunner.query(`DROP TABLE IF EXISTS notifications`);
  }
}
