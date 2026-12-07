import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Negotiated Rate Approval Workflow (SPEC §5.6):
 * - Partners enter their public Rack Rate (`rate_tier = 'rack'`).
 * - Platform Admin (OMG WeCA) proposes negotiated rates targeting one or more
 *   Agencies and/or Brand Clients (`target_org_ids`), starting in
 *   `negotiation_status = 'pending_partner_acceptance'`.
 * - Media Partners one-click accept (or decline) proposals; only `accepted`
 *   negotiated rates take effect in Marketplace, Planner, and Quoting.
 */
export class NegotiatedRateApprovalWorkflow1760000015000 implements MigrationInterface {
  name = 'NegotiatedRateApprovalWorkflow1760000015000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "rate_cards"
        ADD COLUMN IF NOT EXISTS "target_org_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS "negotiation_status" character varying NOT NULL DEFAULT 'accepted',
        ADD COLUMN IF NOT EXISTS "proposed_by_user_id" character varying,
        ADD COLUMN IF NOT EXISTS "proposed_by_org_id" character varying,
        ADD COLUMN IF NOT EXISTS "accepted_at" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "accepted_by_user_id" character varying,
        ADD COLUMN IF NOT EXISTS "declined_at" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "decline_reason" text
    `);

    await queryRunner.query(`
      UPDATE "rate_cards"
      SET "target_org_ids" = jsonb_build_array("agency_org_id")
      WHERE "agency_org_id" IS NOT NULL
        AND jsonb_array_length("target_org_ids") = 0
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "rate_cards_negotiation_status_idx"
        ON "rate_cards" ("organization_id", "rate_tier", "negotiation_status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "rate_cards_negotiation_status_idx"`);
    await queryRunner.query(`
      ALTER TABLE "rate_cards"
        DROP COLUMN IF EXISTS "decline_reason",
        DROP COLUMN IF EXISTS "declined_at",
        DROP COLUMN IF EXISTS "accepted_by_user_id",
        DROP COLUMN IF EXISTS "accepted_at",
        DROP COLUMN IF EXISTS "proposed_by_org_id",
        DROP COLUMN IF EXISTS "proposed_by_user_id",
        DROP COLUMN IF EXISTS "negotiation_status",
        DROP COLUMN IF EXISTS "target_org_ids"
    `);
  }
}
