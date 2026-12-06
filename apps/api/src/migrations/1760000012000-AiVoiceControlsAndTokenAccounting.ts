import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AiVoiceControlsAndTokenAccounting1760000012000 implements MigrationInterface {
  name = 'AiVoiceControlsAndTokenAccounting1760000012000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE organizations
        ADD COLUMN IF NOT EXISTS live_voice_enabled boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS live_voice_max_session_minutes integer NOT NULL DEFAULT 15
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'organizations_live_voice_max_session_minutes_check'
        ) THEN
          ALTER TABLE organizations
            ADD CONSTRAINT organizations_live_voice_max_session_minutes_check
            CHECK (live_voice_max_session_minutes >= 1 AND live_voice_max_session_minutes <= 60);
        END IF;
      END $$;
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS ai_usage_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id varchar(64) NOT NULL,
        user_id varchar(64),
        feature varchar(40) NOT NULL,
        model varchar(80) NOT NULL,
        request_id varchar(120),
        session_id varchar(120),
        provider_response_id varchar(120),
        input_text_tokens integer NOT NULL DEFAULT 0,
        cached_input_text_tokens integer NOT NULL DEFAULT 0,
        output_text_tokens integer NOT NULL DEFAULT 0,
        input_audio_tokens integer NOT NULL DEFAULT 0,
        cached_input_audio_tokens integer NOT NULL DEFAULT 0,
        output_audio_tokens integer NOT NULL DEFAULT 0,
        total_tokens integer NOT NULL DEFAULT 0,
        estimated_cost_usd numeric(12, 6) NOT NULL DEFAULT 0,
        duration_seconds integer,
        status varchar(24) NOT NULL DEFAULT 'succeeded',
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS ai_usage_events_org_created_idx
        ON ai_usage_events (organization_id, created_at DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS ai_usage_events_feature_created_idx
        ON ai_usage_events (feature, created_at DESC)
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS ai_usage_events_session_resp_uniq
        ON ai_usage_events (session_id, provider_response_id)
        WHERE session_id IS NOT NULL AND provider_response_id IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS ai_usage_events_session_resp_uniq`);
    await queryRunner.query(`DROP INDEX IF EXISTS ai_usage_events_feature_created_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS ai_usage_events_org_created_idx`);
    await queryRunner.query(`DROP TABLE IF EXISTS ai_usage_events`);
    await queryRunner.query(`
      ALTER TABLE organizations
        DROP CONSTRAINT IF EXISTS organizations_live_voice_max_session_minutes_check,
        DROP COLUMN IF EXISTS live_voice_max_session_minutes,
        DROP COLUMN IF EXISTS live_voice_enabled
    `);
  }
}
