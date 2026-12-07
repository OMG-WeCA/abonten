import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AgencyNegotiatedRatesAndInvoicing1760000014000 implements MigrationInterface {
  name = 'AgencyNegotiatedRatesAndInvoicing1760000014000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE rate_cards
        ADD COLUMN IF NOT EXISTS agency_org_id varchar(64),
        ADD COLUMN IF NOT EXISTS rate_tier varchar(24) NOT NULL DEFAULT 'rack',
        ADD COLUMN IF NOT EXISTS notes text
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS rate_cards_site_agency_idx
        ON rate_cards (site_id, agency_org_id)
    `);

    await queryRunner.query(`
      ALTER TABLE quotes
        ADD COLUMN IF NOT EXISTS rack_subtotal double precision,
        ADD COLUMN IF NOT EXISTS rack_taxes double precision,
        ADD COLUMN IF NOT EXISTS rack_total double precision,
        ADD COLUMN IF NOT EXISTS negotiated_savings double precision,
        ADD COLUMN IF NOT EXISTS discount_pct double precision,
        ADD COLUMN IF NOT EXISTS rate_tier varchar(24) NOT NULL DEFAULT 'rack',
        ADD COLUMN IF NOT EXISTS invoice_number varchar(48),
        ADD COLUMN IF NOT EXISTS invoiced_at timestamptz,
        ADD COLUMN IF NOT EXISTS paid_at timestamptz,
        ADD COLUMN IF NOT EXISTS payment_reference varchar(120)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS quotes_invoice_number_uniq
        ON quotes (invoice_number)
        WHERE invoice_number IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS quotes_invoice_number_uniq`);
    await queryRunner.query(`
      ALTER TABLE quotes
        DROP COLUMN IF EXISTS payment_reference,
        DROP COLUMN IF EXISTS paid_at,
        DROP COLUMN IF EXISTS invoiced_at,
        DROP COLUMN IF EXISTS invoice_number,
        DROP COLUMN IF EXISTS rate_tier,
        DROP COLUMN IF EXISTS discount_pct,
        DROP COLUMN IF EXISTS negotiated_savings,
        DROP COLUMN IF EXISTS rack_total,
        DROP COLUMN IF EXISTS rack_taxes,
        DROP COLUMN IF EXISTS rack_subtotal
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS rate_cards_site_agency_idx`);
    await queryRunner.query(`
      ALTER TABLE rate_cards
        DROP COLUMN IF EXISTS notes,
        DROP COLUMN IF EXISTS rate_tier,
        DROP COLUMN IF EXISTS agency_org_id
    `);
  }
}
