import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds persisted partner hold-extension request columns to bookings (#1075, #1076)
 * as a dedicated reversible migration so databases that already applied
 * PlanVersionsAndClientApprovals1760000016000 migrate cleanly.
 */
export class BookingPendingHoldExtensions1760000017000 implements MigrationInterface {
  name = 'BookingPendingHoldExtensions1760000017000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "bookings"
        ADD COLUMN IF NOT EXISTS "pending_extension_hours" integer,
        ADD COLUMN IF NOT EXISTS "pending_extension_requested_at" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "pending_extension_requested_by" uuid
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_bookings_pending_extension"
        ON "bookings" ("pending_extension_requested_at")
        WHERE "pending_extension_hours" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_bookings_pending_extension"`);
    await queryRunner.query(`
      ALTER TABLE "bookings"
        DROP COLUMN IF EXISTS "pending_extension_requested_by",
        DROP COLUMN IF EXISTS "pending_extension_requested_at",
        DROP COLUMN IF EXISTS "pending_extension_hours"
    `);
  }
}
