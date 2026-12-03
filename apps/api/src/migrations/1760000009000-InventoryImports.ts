import { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive job journal. Existing inventory is never rewritten or deduplicated. */
export class InventoryImports1760000009000 implements MigrationInterface {
  name = 'InventoryImports1760000009000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE import_jobs (
        id uuid PRIMARY KEY, organization_id text NOT NULL, actor_user_id text NOT NULL,
        actor_session_version integer NOT NULL, version text NOT NULL,
        file_name text NOT NULL, file_hash text NOT NULL, content_hash text NOT NULL,
        plan jsonb NOT NULL, issues jsonb NOT NULL,
        status text NOT NULL CHECK (status IN ('preview','queued','paused','blocked','completed','archived')),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (organization_id,content_hash)
      );
      CREATE INDEX import_jobs_pending ON import_jobs (created_at) WHERE status='queued';
      CREATE INDEX import_jobs_organization ON import_jobs (organization_id,created_at DESC);
      CREATE TABLE import_items (
        id uuid PRIMARY KEY, job_id uuid NOT NULL REFERENCES import_jobs(id),
        code text NOT NULL, normalized_code text NOT NULL, row_number integer NOT NULL,
        plan jsonb NOT NULL, status text NOT NULL CHECK (status IN ('pending','created','failed')),
        site_id text, error text, UNIQUE(job_id,normalized_code)
      );
      CREATE TABLE import_media (
        id uuid PRIMARY KEY, item_id uuid NOT NULL REFERENCES import_items(id),
        row_number integer NOT NULL, file_name text NOT NULL, kind text NOT NULL,
        metadata jsonb NOT NULL,
        status text NOT NULL CHECK (status IN ('missing','staged','attached','failed')),
        storage_ref text, content_sha256 text, content_type text, byte_size integer,
        asset_id text, error text, staging_token uuid, UNIQUE(item_id,file_name)
      );
      CREATE TABLE import_code_claims (
        organization_id text NOT NULL, normalized_code text NOT NULL,
        request_id text NOT NULL UNIQUE, site_id text,
        PRIMARY KEY (organization_id,normalized_code)
      );
      CREATE FUNCTION protect_imported_site_code() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE claim import_code_claims%ROWTYPE;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtextextended(NEW.organization_id || ':' || lower(btrim(NEW.code)),0));
        SELECT * INTO claim FROM import_code_claims
          WHERE organization_id=NEW.organization_id AND normalized_code=lower(btrim(NEW.code));
        IF FOUND AND NEW.id::text IS DISTINCT FROM claim.site_id
          AND NEW.client_request_id IS DISTINCT FROM claim.request_id THEN
          RAISE EXCEPTION 'This partner site code is reserved by an inventory import' USING ERRCODE='23505';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER protect_imported_site_code BEFORE INSERT OR UPDATE OF code,organization_id
        ON billboard_sites FOR EACH ROW EXECUTE FUNCTION protect_imported_site_code();
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    const rows = await q.query('SELECT 1 FROM import_items WHERE site_id IS NOT NULL LIMIT 1');
    if (rows.length)
      throw new Error(
        'Archive and reconcile completed imports before removing their durable journal.',
      );
    await q.query(`DROP TRIGGER protect_imported_site_code ON billboard_sites;
      DROP FUNCTION protect_imported_site_code();
      DROP TABLE import_media; DROP TABLE import_items;
      DROP TABLE import_code_claims; DROP TABLE import_jobs;`);
  }
}
