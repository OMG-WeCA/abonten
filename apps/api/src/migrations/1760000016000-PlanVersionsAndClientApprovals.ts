import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Org-owned immutable plan versions (v1, v2, …) and in-app client approval
 * workflow tied to campaigns and partner holds (SPEC §5.3 2026-12-10 amendment).
 */
export class PlanVersionsAndClientApprovals1760000016000 implements MigrationInterface {
  name = 'PlanVersionsAndClientApprovals1760000016000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "plan_versions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "campaign_id" uuid NOT NULL,
        "agency_org_id" uuid NOT NULL,
        "client_org_id" uuid,
        "source_draft_id" uuid,
        "version_number" integer NOT NULL,
        "status" character varying(32) NOT NULL DEFAULT 'locked',
        "campaign_name" character varying(160) NOT NULL,
        "country_code" character varying(8) NOT NULL DEFAULT 'NG',
        "currency" character varying(8) NOT NULL DEFAULT 'NGN',
        "budget_basis" character varying(32) NOT NULL DEFAULT 'media_and_production',
        "commercial_model" character varying(32) NOT NULL DEFAULT 'transparent_fee',
        "against_budget_amount" double precision NOT NULL DEFAULT 0,
        "against_budget_pct" double precision,
        "grand_total_payable" double precision NOT NULL DEFAULT 0,
        "earliest_hold_expires_at" TIMESTAMP WITH TIME ZONE,
        "snapshot_json" jsonb NOT NULL,
        "created_by_user_id" uuid NOT NULL,
        "sent_at" TIMESTAMP WITH TIME ZONE,
        "sent_by_user_id" uuid,
        "approved_at" TIMESTAMP WITH TIME ZONE,
        "approved_by_user_id" uuid,
        "approval_note" text,
        "confirmed_at" TIMESTAMP WITH TIME ZONE,
        "confirmed_by_user_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_plan_versions_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_plan_versions_campaign_ver" UNIQUE ("campaign_id", "version_number")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_plan_versions_agency_updated"
        ON "plan_versions" ("agency_org_id", "updated_at" DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_plan_versions_client_status"
        ON "plan_versions" ("client_org_id", "status", "sent_at" DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_plan_versions_source_draft"
        ON "plan_versions" ("source_draft_id")
    `);

    await queryRunner.query(`
      ALTER TABLE "bookings"
        ADD COLUMN IF NOT EXISTS "pending_extension_hours" integer,
        ADD COLUMN IF NOT EXISTS "pending_extension_requested_at" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "pending_extension_requested_by" uuid
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "bookings"
        DROP COLUMN IF EXISTS "pending_extension_requested_by",
        DROP COLUMN IF EXISTS "pending_extension_requested_at",
        DROP COLUMN IF EXISTS "pending_extension_hours"
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_plan_versions_source_draft"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_plan_versions_client_status"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_plan_versions_agency_updated"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "plan_versions"`);
  }
}
