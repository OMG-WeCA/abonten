import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { DataSource, type EntityManager } from 'typeorm';
import sharp from 'sharp';
import { AppDataSource } from '../../data-source';
import { ENTITIES } from '../../common/entities';
import { DatabaseService } from '../../common/database.service';
import { StorageService } from '../../common/storage.service';
import { CapabilityResolverService } from '../../capabilities/capability-resolver.service';
import type { AuthenticatedUser } from '../../auth/authenticated-user';
import { InventoryService } from '../inventory.service';
import { boundedImportStorage, InventoryImportService } from './import.service';
import { IMPORT_COLUMNS, type ImportSheet } from './import-contract';

const url = process.env.POSTGRES_INTEGRATION_URL;
type Value = string | number | boolean;
type Row = Record<string, Value>;
const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const column = (n: number): string =>
  n < 26
    ? String.fromCharCode(65 + n)
    : String.fromCharCode(64 + Math.floor(n / 26)) + String.fromCharCode(65 + (n % 26));
const cell = (ref: string, v: Value): string =>
  typeof v === 'string'
    ? `<c r="${ref}" t="inlineStr"><is><t>${escape(v)}</t></is></c>`
    : `<c r="${ref}"${typeof v === 'boolean' ? ' t="b"' : ''}><v>${typeof v === 'boolean' ? Number(v) : v}</v></c>`;
function crc32(b: Buffer) {
  let c = 0xffffffff;
  for (const byte of b) {
    c ^= byte;
    for (let n = 0; n < 8; n++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}
/** Only builds small synthetic test archives; never used by the application. */
function zip(parts: Record<string, string>): Buffer {
  const chunks: Buffer[] = [],
    directory: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of Object.entries(parts)) {
    const n = Buffer.from(name),
      b = Buffer.from(value),
      crc = crc32(b),
      local = Buffer.alloc(30),
      central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(b.length, 18);
    local.writeUInt32LE(b.length, 22);
    local.writeUInt16LE(n.length, 26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(b.length, 20);
    central.writeUInt32LE(b.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, n, b);
    directory.push(central, n);
    offset += 30 + n.length + b.length;
  }
  const d = Buffer.concat(directory),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(d.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, d, end]);
}
function workbook(
  codes = ['TEST-001'],
  options: { media?: boolean; name?: string; decoration?: string } = {},
) {
  const rows: Record<ImportSheet, Row[]> = { Sites: [], Faces: [], Rates: [], Media: [] };
  for (const code of codes) {
    rows.Sites.push({
      code,
      name: options.name ?? 'FICTIONAL integration fixture',
      format: 'static',
      latitude: 5.6037,
      longitude: -0.187,
      city: 'Accra',
      country: 'Ghana',
      width: 12,
      height: 4,
      units: 'm',
    });
    rows.Faces.push({
      siteCode: code,
      faceLabel: 'Face A',
      width: 12,
      height: 4,
      units: 'm',
      bookable: true,
    });
    rows.Rates.push({
      siteCode: code,
      faceLabel: 'Face A',
      currency: 'GHS',
      'rates.perMonth': 18000,
      effectiveFrom: '2026-01-01',
    });
    if (options.media)
      rows.Media.push({
        siteCode: code,
        fileName: code + '.png',
        kind: 'front',
        capturedAt: '2026-01-01',
      });
  }
  const names = Object.keys(IMPORT_COLUMNS) as ImportSheet[],
    ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const parts: Record<string, string> = {
    '[Content_Types].xml':
      '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml" /></Types>',
    'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="r${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${names.map((n, i) => `<Relationship Id="r${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
  };
  for (const [i, name] of names.entries()) {
    const headers: readonly string[] = IMPORT_COLUMNS[name];
    parts[`xl/worksheets/sheet${i + 1}.xml`] =
      `<worksheet xmlns="${ns}"><sheetData><row r="1">${headers.map((h, j) => cell(column(j) + '1', h)).join('')}</row>${rows[name].map((r, k) => `<row r="${k + 2}">${headers.map((h, j) => (r[h] === undefined ? '' : cell(column(j) + (k + 2), r[h]))).join('')}</row>`).join('')}</sheetData></worksheet>`;
  }
  if (options.decoration)
    parts['docProps/core.xml'] =
      `<properties><title>${escape(options.decoration)}</title></properties>`;
  return {
    originalname: 'synthetic.xlsx',
    mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: zip(parts),
  };
}
class FaultDatabase extends DatabaseService {
  loseNextCommit = false;
  override async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    const value = await super.transaction(work);
    if (this.loseNextCommit) {
      this.loseNextCommit = false;
      throw new Error('Synthetic lost commit acknowledgement');
    }
    return value;
  }
}
async function setup(legacy = false) {
  if (!url) throw new Error('POSTGRES_INTEGRATION_URL must identify disposable PostgreSQL.');
  const schema = 'inventory_import_' + randomUUID().replaceAll('-', '');
  const admin = new DataSource({ type: 'postgres', url });
  await admin.initialize();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const migrations = (AppDataSource.options.migrations as Array<{ name: string }>).filter(
    (migration) =>
      !legacy ||
      Number(migration.name.match(/(\d{13})$/)?.[1] ?? 0) <= 1760000006000 ||
      migration.name === 'InventoryImports1760000009000',
  );
  const ds = new DataSource({
    type: 'postgres',
    url,
    entities: ENTITIES,
    migrations: migrations as NonNullable<typeof AppDataSource.options.migrations>,
    logging: false,
    extra: { options: `-c search_path=${schema},public`, max: 8 },
  });
  await ds.initialize();
  await ds.runMigrations();
  const org = randomUUID(),
    otherOrg = randomUUID(),
    userId = randomUUID(),
    otherUserId = randomUUID();
  for (const [id, name] of [
    [org, 'Fictional test owner'],
    [otherOrg, 'Fictional other owner'],
  ])
    await ds.query(
      "INSERT INTO organizations(id,name,type,country,status) VALUES($1,$2,'media_partner','Ghana','active')",
      [id, name],
    );
  for (const [id, tenant] of [
    [userId, org],
    [otherUserId, otherOrg],
  ]) {
    await ds.query(
      "INSERT INTO users(id,email,name,status) VALUES($1,$2,'Fictional tester','active')",
      [id, id + '@example.invalid'],
    );
    await ds.query(
      "INSERT INTO memberships(user_id,organization_id,role,status) VALUES($1,$2,'org_owner','active')",
      [id, tenant],
    );
  }
  const user: AuthenticatedUser = {
    userId,
    email: userId + '@example.invalid',
    activeOrgId: org,
    sessionVersion: 0,
  };
  const other: AuthenticatedUser = {
    userId: otherUserId,
    email: otherUserId + '@example.invalid',
    activeOrgId: otherOrg,
    sessionVersion: 0,
  };
  const stored = new Map<string, Buffer>();
  let storageFault: 'before' | 'after' | undefined;
  const storage = {
    async store(ref: string, bytes: Buffer) {
      if (storageFault === 'before') throw Error('Synthetic storage unavailable');
      stored.set(ref, Buffer.from(bytes));
      if (storageFault === 'after') throw Error('Synthetic lost storage acknowledgement');
      return ref;
    },
    async read(ref: string) {
      const b = stored.get(ref);
      if (!b) throw Error('Synthetic missing object');
      return Buffer.from(b);
    },
    async remove(ref: string) {
      stored.delete(ref);
    },
  } as unknown as StorageService;
  const db = new FaultDatabase(ds),
    resolver = new CapabilityResolverService();
  const controlled = () => {
    const service = new InventoryImportService(db, resolver, storage),
      tick = service.tick.bind(service);
    service.tick = async () => {}; // Deterministic scheduling only in this fixture.
    return { service, tick };
  };
  const { service, tick } = controlled();
  const drain = async (id: string, limit = 12) => {
    for (let i = 0; i < limit; i++) {
      const job = await service.get(user, org, id);
      if (job.status !== 'queued') return job;
      await tick();
    }
    throw Error('Synthetic fixture exceeded its bounded drain');
  };
  // Job-attempt audit entries may grow; inventory mutation audits must not duplicate.
  const count = async (table: string) =>
    Number(
      (
        await ds.query(
          `SELECT count(*)::int AS n FROM ${table}${table === 'audit_logs' ? " WHERE action NOT LIKE 'inventory.import.%'" : ''}`,
        )
      )[0].n,
    );
  const close = async () => {
    service.onModuleDestroy();
    await ds.destroy();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.destroy();
  };
  return {
    schema,
    ds,
    db,
    org,
    otherOrg,
    user,
    other,
    stored,
    storage,
    service,
    tick,
    controlled,
    drain,
    count,
    close,
    setStorageFault: (v: typeof storageFault) => {
      storageFault = v;
    },
  };
}
type Fixture = Awaited<ReturnType<typeof setup>>;
async function fixture(work: (f: Fixture) => Promise<void>, legacy = false) {
  const f = await setup(legacy);
  try {
    await work(f);
  } finally {
    await f.close();
  }
}
const png = async (name = 'TEST-001.png') => ({
  originalname: name,
  mimetype: 'image/png',
  buffer: await sharp({ create: { width: 20, height: 10, channels: 3, background: 'red' } })
    .png()
    .toBuffer(),
});
async function preview(f: Fixture, codes?: string[], options?: Parameters<typeof workbook>[1]) {
  const job = await f.service.preview(f.user, f.org, workbook(codes, options));
  assert.deepEqual(
    job.issues.filter((x) => x.severity === 'error'),
    [],
  );
  return job;
}

describe(
  'durable inventory importer against disposable PostgreSQL',
  { skip: !url, concurrency: false },
  () => {
    it('previews without inventory writes, atomically creates linked drafts, and returns identical IDs on repeat commit', async () =>
      fixture(async (f) => {
        const job = await preview(f);
        assert.equal(await f.count('billboard_sites'), 0);
        await assert.rejects(f.service.commit(f.user, f.org, job.id, 'changed-plan'));
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        const done = await f.drain(job.id);
        assert.equal(done.status, 'completed');
        assert.equal(done.totals.created, 1);
        assert.equal(await f.count('site_faces'), 1);
        assert.equal(await f.count('rate_cards'), 1);
        assert.equal((await f.ds.query('SELECT status FROM billboard_sites'))[0].status, 'draft');
        const auditCount = await f.count('audit_logs');
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        const replay = await f.drain(job.id);
        assert.equal(replay.items[0].siteId, done.items[0].siteId);
        assert.equal(await f.count('billboard_sites'), 1);
        assert.equal(await f.count('audit_logs'), auditCount);
      }));

    it('deduplicates identical and re-saved workbook facts, but does not overwrite different batches with the same code', async () =>
      fixture(async (f) => {
        const a = await preview(f),
          same = await f.service.preview(f.user, f.org, workbook()),
          resaved = await f.service.preview(
            f.user,
            f.org,
            workbook(undefined, { decoration: 'Different Excel metadata' }),
          );
        assert.equal(a.id, same.id);
        assert.equal(a.id, resaved.id);
        assert.equal(await f.count('import_jobs'), 1);
        const changed = await preview(f, undefined, { name: 'Different proposed fixture' });
        assert.notEqual(changed.id, a.id);
        await f.service.commit(f.user, f.org, a.id, a.contentHash);
        await f.drain(a.id);
        await assert.rejects(f.service.commit(f.user, f.org, changed.id, changed.contentHash));
        assert.equal(
          (await f.ds.query('SELECT name FROM billboard_sites'))[0].name,
          'FICTIONAL integration fixture',
        );
      }));

    for (const action of ['inventory.face.added', 'inventory.rate_card.created'])
      it(`rolls back the parent and all linked writes when ${action} audit fails`, async () =>
        fixture(async (f) => {
          const job = await preview(f);
          await f.ds.query(
            `ALTER TABLE audit_logs ADD CONSTRAINT synthetic_fault CHECK (action <> '${action}')`,
          );
          await f.service.commit(f.user, f.org, job.id, job.contentHash);
          await f.tick();
          assert.equal((await f.service.get(f.user, f.org, job.id)).status, 'blocked');
          for (const table of [
            'billboard_sites',
            'site_faces',
            'rate_cards',
            'import_code_claims',
            'audit_logs',
          ])
            assert.equal(await f.count(table), 0, table);
          await f.ds.query('ALTER TABLE audit_logs DROP CONSTRAINT synthetic_fault');
          await f.service.commit(f.user, f.org, job.id, job.contentHash);
          assert.equal((await f.drain(job.id)).totals.created, 1);
        }));

    it('rolls back child records when the final progress write fails', async () =>
      fixture(async (f) => {
        const job = await preview(f);
        await f.ds.query(
          "ALTER TABLE import_items ADD CONSTRAINT synthetic_journal_fault CHECK(status <> 'created')",
        );
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.tick();
        for (const table of ['billboard_sites', 'site_faces', 'rate_cards', 'audit_logs'])
          assert.equal(await f.count(table), 0, table);
        await f.ds.query('ALTER TABLE import_items DROP CONSTRAINT synthetic_journal_fault');
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.drain(job.id);
        assert.equal(await f.count('billboard_sites'), 1);
      }));

    it('reconciles a lost database commit acknowledgement without creating duplicate children or audits', async () =>
      fixture(async (f) => {
        const job = await preview(f);
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        f.db.loseNextCommit = true;
        await f.tick();
        assert.equal((await f.service.get(f.user, f.org, job.id)).totals.created, 1);
        const auditCount = await f.count('audit_logs');
        await f.drain(job.id);
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.drain(job.id);
        assert.equal(await f.count('site_faces'), 1);
        assert.equal(await f.count('rate_cards'), 1);
        assert.equal(await f.count('audit_logs'), auditCount);
      }));

    it('serializes competing workers and reserves imported codes against ordinary manual creation', async () =>
      fixture(async (f) => {
        const a = await preview(f),
          b = await preview(f, undefined, { name: 'Competing batch fixture' });
        await f.service.commit(f.user, f.org, a.id, a.contentHash);
        await f.service.commit(f.user, f.org, b.id, b.contentHash);
        const second = f.controlled();
        await Promise.all([f.tick(), second.tick()]);
        for (let i = 0; i < 6; i++) await Promise.all([f.tick(), second.tick()]);
        assert.equal(await f.count('billboard_sites'), 1);
        assert.equal(await f.count('site_faces'), 1);
        const states = await f.ds.query('SELECT status FROM import_jobs');
        assert.ok(states.some((s: { status: string }) => s.status === 'completed'));
        assert.ok(states.some((s: { status: string }) => s.status === 'blocked'));
        const domain = new InventoryService(f.db, new CapabilityResolverService(), f.storage);
        await assert.rejects(
          domain.createSite(f.org, {
            code: ' test-001 ',
            name: 'Fictional duplicate',
            format: 'static',
            latitude: 5.6,
            longitude: -0.2,
            city: 'Accra',
            country: 'Ghana',
            width: 1,
            height: 1,
          }),
        );
        second.service.onModuleDestroy();
      }));

    it('arbitrates genuinely concurrent manual creation and import without duplicate partner codes', async () =>
      fixture(async (f) => {
        const job = await preview(f);
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        const domain = new InventoryService(f.db, new CapabilityResolverService(), f.storage);
        const outcomes = await Promise.allSettled([
          f.tick(),
          domain.createSite(f.org, {
            code: 'test-001',
            name: 'Fictional concurrent manual record',
            format: 'static',
            latitude: 5.6,
            longitude: -0.2,
            city: 'Accra',
            country: 'Ghana',
            width: 1,
            height: 1,
          }),
        ]);
        assert.equal(outcomes[0].status, 'fulfilled');
        assert.equal(await f.count('billboard_sites'), 1);
        const state = await f.service.get(f.user, f.org, job.id);
        assert.ok(state.totals.created === 1 || state.totals.failed === 1);
        assert.equal(await f.count('site_faces'), state.totals.created);
      }));

    for (const concurrent of [false, true])
      it(`rejects ${concurrent ? 'concurrent' : 'preexisting'} reuse of the import request ID by a different manual site`, async () =>
        fixture(async (f) => {
          const job = await preview(f);
          const [item] = await f.ds.query('SELECT id FROM import_items WHERE job_id=$1', [job.id]);
          const domain = new InventoryService(f.db, new CapabilityResolverService(), f.storage);
          const manual = () =>
            domain.createSite(f.org, {
              code: 'MANUAL-OTHER',
              name: 'Fictional unrelated manual record',
              clientRequestId: item.id,
              format: 'static',
              latitude: 5.6,
              longitude: -0.2,
              city: 'Accra',
              country: 'Ghana',
              width: 1,
              height: 1,
            });
          if (!concurrent) await manual();
          await f.service.commit(f.user, f.org, job.id, job.contentHash);
          if (concurrent) await Promise.allSettled([f.tick(), manual()]);
          else await f.tick();
          const rows = await f.ds.query('SELECT id,code,name FROM billboard_sites');
          assert.equal(rows.length, 1);
          const state = await f.service.get(f.user, f.org, job.id);
          if (rows[0].code === 'MANUAL-OTHER') {
            assert.equal(rows[0].name, 'Fictional unrelated manual record');
            assert.equal(state.status, 'blocked');
            assert.equal(state.totals.failed, 1);
            assert.equal(state.totals.created, 0);
            assert.equal(await f.count('site_faces'), 0);
            assert.equal(await f.count('rate_cards'), 0);
            assert.equal(await f.count('import_code_claims'), 0);
          } else {
            assert.ok(concurrent, 'a preexisting manual site must never be replaced');
            assert.equal(rows[0].code, 'TEST-001');
            assert.equal(state.totals.created, 1);
            assert.equal(await f.count('site_faces'), 1);
            assert.equal(await f.count('rate_cards'), 1);
          }
        }));

    it('rejects existing ambiguous legacy codes without selecting or overwriting either record', async () =>
      fixture(async (f) => {
        const domain = new InventoryService(f.db, new CapabilityResolverService(), f.storage);
        for (const code of ['TEST-001', 'test-001'])
          await domain.createSite(f.org, {
            code,
            name: 'Fictional legacy record',
            format: 'static',
            latitude: 5.6,
            longitude: -0.2,
            city: 'Accra',
            country: 'Ghana',
            width: 1,
            height: 1,
          });
        const job = await f.service.preview(f.user, f.org, workbook());
        assert.equal(job.canCommit, false);
        assert.ok(job.issues.some((i) => i.code === 'existing_code'));
        await assert.rejects(f.service.commit(f.user, f.org, job.id, job.contentHash));
        assert.equal(await f.count('billboard_sites'), 2);
      }));

    it('pauses between site units and a new worker resumes only the remaining sites', async () =>
      fixture(async (f) => {
        const job = await preview(f, ['TEST-001', 'TEST-002']);
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.tick();
        const paused = await f.service.cancel(f.user, f.org, job.id);
        assert.equal(paused.status, 'paused');
        assert.equal(paused.totals.created, 1);
        const restarted = f.controlled();
        await restarted.tick();
        assert.equal(await f.count('billboard_sites'), 1);
        await restarted.service.commit(f.user, f.org, job.id, job.contentHash);
        for (let i = 0; i < 3; i++) await restarted.tick();
        const done = await restarted.service.get(f.user, f.org, job.id);
        assert.equal(done.status, 'completed');
        assert.equal(done.totals.created, 2);
        assert.equal(await f.count('site_faces'), 2);
        restarted.service.onModuleDestroy();
      }));

    it('honors cancellation during an atomic site unit and does not start its next site', async () =>
      fixture(async (f) => {
        const job = await preview(f, ['TEST-001', 'TEST-002']);
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.ds
          .query(`CREATE FUNCTION synthetic_short_pause() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.4); RETURN NEW; END $$;
          CREATE TRIGGER synthetic_short_pause BEFORE INSERT ON site_faces FOR EACH ROW EXECUTE FUNCTION synthetic_short_pause()`);
        const running = f.tick();
        let reached = false;
        for (let i = 0; i < 50; i++) {
          const rows = await f.ds.query(
            "SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE '%INSERT INTO%site_faces%' AND query NOT LIKE '%pg_stat_activity%' AND state='active'",
          );
          if (rows.length) {
            reached = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(reached, true);
        const cancelling = f.service.cancel(f.user, f.org, job.id);
        await running;
        const paused = await cancelling;
        assert.equal(paused.status, 'paused');
        assert.equal(paused.totals.created, 1);
        await f.tick();
        assert.equal(await f.count('billboard_sites'), 1);
        await f.ds.query(
          'DROP TRIGGER synthetic_short_pause ON site_faces; DROP FUNCTION synthetic_short_pause()',
        );
      }));

    it('stops after mid-batch revocation and permits an authorized colleague to resume unfinished sites', async () =>
      fixture(async (f) => {
        const job = await preview(f, ['TEST-001', 'TEST-002']);
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.tick();
        await f.ds.query(
          "UPDATE memberships SET status='revoked' WHERE user_id=$1 AND organization_id=$2",
          [f.user.userId, f.org],
        );
        await f.tick();
        assert.equal(await f.count('billboard_sites'), 1);
        await f.ds.query(
          "INSERT INTO memberships(user_id,organization_id,role,status) VALUES($1,$2,'inventory_manager','active')",
          [f.other.userId, f.org],
        );
        const colleague = { ...f.other, activeOrgId: f.org };
        await f.service.commit(colleague, f.org, job.id, job.contentHash);
        await f.tick();
        await f.tick();
        assert.equal((await f.service.get(colleague, f.org, job.id)).totals.created, 2);
        assert.equal(await f.count('site_faces'), 2);
      }));

    for (const change of ['membership', 'capability', 'organization', 'user', 'session'])
      it(`rechecks ${change} before queued work and performs no stale-authority write`, async () =>
        fixture(async (f) => {
          const job = await preview(f);
          await f.service.commit(f.user, f.org, job.id, job.contentHash);
          if (change === 'membership')
            await f.ds.query("UPDATE memberships SET status='revoked' WHERE user_id=$1", [
              f.user.userId,
            ]);
          if (change === 'capability')
            await f.ds.query(
              "INSERT INTO user_capability_overrides(user_id,organization_id,capability,action) VALUES($1,$2,'INVENTORY_CREATE','revoke')",
              [f.user.userId, f.org],
            );
          if (change === 'organization')
            await f.ds.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.org]);
          if (change === 'user')
            await f.ds.query("UPDATE users SET status='suspended' WHERE id=$1", [f.user.userId]);
          if (change === 'session')
            await f.ds.query('UPDATE users SET session_version=session_version+1 WHERE id=$1', [
              f.user.userId,
            ]);
          await f.tick();
          assert.equal(await f.count('billboard_sites'), 0);
          assert.equal(
            (await f.ds.query('SELECT status FROM import_jobs WHERE id=$1', [job.id]))[0].status,
            'blocked',
          );
          await assert.rejects(f.service.commit(f.user, f.org, job.id, job.contentHash));
        }));

    it('isolates job details, commit, pause, reports and media from another authorized partner', async () =>
      fixture(async (f) => {
        const job = await preview(f, undefined, { media: true }),
          file = await png();
        for (const action of [
          () => f.service.get(f.other, f.otherOrg, job.id),
          () => f.service.commit(f.other, f.otherOrg, job.id, job.contentHash),
          () => f.service.cancel(f.other, f.otherOrg, job.id),
          () => f.service.discard(f.other, f.otherOrg, job.id),
          () => f.service.errors(f.other, f.otherOrg, job.id),
          () => f.service.attachment(f.other, f.otherOrg, job.id, file),
        ])
          await assert.rejects(action);
        assert.equal((await f.service.list(f.other, f.otherOrg)).items.length, 0);
        assert.equal(f.stored.size, 0);
        assert.equal(await f.count('billboard_sites'), 0);
      }));

    for (const fault of ['before', 'after'] as const)
      it(`recovers a media persistence failure ${fault} object storage without inventing a successful attachment`, async () =>
        fixture(async (f) => {
          const job = await preview(f, undefined, { media: true }),
            file = await png();
          f.setStorageFault(fault);
          await assert.rejects(f.service.attachment(f.user, f.org, job.id, file));
          assert.equal(
            (await f.service.get(f.user, f.org, job.id)).items[0].media[0].status,
            'missing',
          );
          assert.equal(await f.count('site_assets'), 0);
          f.setStorageFault(undefined);
          await f.service.attachment(f.user, f.org, job.id, file);
          await f.service.commit(f.user, f.org, job.id, job.contentHash);
          const done = await f.drain(job.id);
          assert.equal(done.items[0].media[0].status, 'attached');
          assert.equal(await f.count('site_assets'), 1);
          assert.equal(f.stored.size, 1);
          await f.service.attachment(f.user, f.org, job.id, file);
          await f.service.commit(f.user, f.org, job.id, job.contentHash);
          await f.drain(job.id);
          assert.equal(await f.count('site_assets'), 1);
          assert.equal(
            (
              await f.ds.query(
                "SELECT count(*)::int AS n FROM audit_logs WHERE action='inventory.asset.added'",
              )
            )[0].n,
            1,
          );
        }));

    it('retains uncertain staged bytes and rolls back attachment audit failure, then retries the same original', async () =>
      fixture(async (f) => {
        const job = await preview(f, undefined, { media: true }),
          file = await png();
        await f.service.attachment(f.user, f.org, job.id, file);
        await f.ds.query(
          "ALTER TABLE audit_logs ADD CONSTRAINT synthetic_asset_fault CHECK(action <> 'inventory.asset.added')",
        );
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.tick();
        await f.tick();
        assert.equal(await f.count('billboard_sites'), 1);
        assert.equal(await f.count('site_assets'), 0);
        assert.equal(f.stored.size, 1);
        await f.ds.query('ALTER TABLE audit_logs DROP CONSTRAINT synthetic_asset_fault');
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.drain(job.id);
        assert.equal(await f.count('site_assets'), 1);
      }));

    it('rejects corrupt staged bytes and changed replacements, while allowing original-byte recovery', async () =>
      fixture(async (f) => {
        const job = await preview(f, undefined, { media: true }),
          file = await png();
        await f.service.attachment(f.user, f.org, job.id, file);
        const key = [...f.stored.keys()][0];
        f.stored.set(key, Buffer.from('corrupt'));
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.tick();
        await f.tick();
        assert.equal(await f.count('site_assets'), 0);
        await assert.rejects(
          f.service.attachment(f.user, f.org, job.id, {
            ...file,
            buffer: await sharp(file.buffer).resize(21, 11).png().toBuffer(),
          }),
        );
        await f.service.attachment(f.user, f.org, job.id, file);
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.drain(job.id);
        assert.equal(await f.count('site_assets'), 1);
        assert.deepEqual(f.stored.get(key), file.buffer);
      }));

    it('creates incomplete drafts when media is missing, and later resumes attachment without duplicating the site', async () =>
      fixture(async (f) => {
        const job = await preview(f, undefined, { media: true });
        assert.ok(job.issues.some((i) => i.code === 'missing_file'));
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        const done = await f.drain(job.id);
        assert.equal(done.status, 'completed');
        assert.equal(await f.count('site_assets'), 0);
        await f.service.attachment(f.user, f.org, job.id, await png());
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.drain(job.id);
        assert.equal(await f.count('billboard_sites'), 1);
        assert.equal(await f.count('site_assets'), 1);
      }));

    it('reconciles a lost media COMMIT acknowledgement without deleting referenced evidence', async () =>
      fixture(async (f) => {
        const job = await preview(f, undefined, { media: true }),
          file = await png();
        await f.service.attachment(f.user, f.org, job.id, file);
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.tick();
        f.db.loseNextCommit = true;
        await f.tick();
        assert.equal(await f.count('site_assets'), 1);
        const [asset] = await f.ds.query('SELECT storage_ref FROM site_assets');
        assert.deepEqual(f.stored.get(asset.storage_ref), file.buffer);
        assert.equal(
          (await f.service.get(f.user, f.org, job.id)).items[0].media[0].status,
          'attached',
        );
        await f.drain(job.id);
        await f.service.commit(f.user, f.org, job.id, job.contentHash);
        await f.drain(job.id);
        assert.equal(await f.count('site_assets'), 1);
        assert.deepEqual(f.stored.get(asset.storage_ref), file.buffer);
      }));

    it('reconciles journalled media intent after storage writes but before staging acknowledgement', async () =>
      fixture(async (f) => {
        const job = await preview(f, undefined, { media: true }),
          file = await png();
        f.setStorageFault('after');
        await assert.rejects(f.service.attachment(f.user, f.org, job.id, file));
        f.setStorageFault(undefined);
        assert.equal(
          (await f.service.get(f.user, f.org, job.id)).items[0].media[0].status,
          'missing',
        );
        // No second upload: restart finds the persisted intent and verifies original bytes.
        const restarted = f.controlled();
        await restarted.service.commit(f.user, f.org, job.id, job.contentHash);
        for (let i = 0; i < 3; i++) await restarted.tick();
        assert.equal(
          (await restarted.service.get(f.user, f.org, job.id)).items[0].media[0].status,
          'attached',
        );
        assert.equal(await f.count('site_assets'), 1);
        restarted.service.onModuleDestroy();
      }));

    for (const partiallyCompleted of [false, true])
      it(`restores an archived ${partiallyCompleted ? 'partially completed' : 'unstarted'} plan only through deliberate preview and explicit commit`, async () =>
        fixture(async (f) => {
          const codes = ['TEST-001', 'TEST-002'],
            job = await preview(f, codes);
          if (partiallyCompleted) {
            await f.service.commit(f.user, f.org, job.id, job.contentHash);
            await f.tick();
            await f.service.cancel(f.user, f.org, job.id);
          }
          const before = await f.service.get(f.user, f.org, job.id);
          const archived = await f.service.discard(f.user, f.org, job.id);
          assert.equal(archived.status, 'archived');
          await assert.rejects(f.service.commit(f.user, f.org, job.id, job.contentHash));
          const restored = await f.service.preview(
            f.user,
            f.org,
            workbook(codes, { decoration: 'Deliberate re-upload' }),
          );
          assert.equal(restored.id, job.id);
          assert.equal(restored.status, 'preview');
          assert.equal(restored.totals.created, before.totals.created);
          assert.deepEqual(
            restored.items.map((i) => i.siteId),
            before.items.map((i) => i.siteId),
          );
          await f.tick();
          assert.equal(await f.count('billboard_sites'), before.totals.created);
          await f.service.commit(f.user, f.org, job.id, job.contentHash);
          assert.equal((await f.drain(job.id)).totals.created, 2);
          assert.equal(await f.count('site_faces'), 2);
        }));

    for (const operation of ['read', 'store'] as const)
      it(
        `bounds a never-resolving object ${operation}, releases worker locks, and allows cancellation and another job`,
        { timeout: 10000 },
        async () =>
          fixture(async (f) => {
            const job = await preview(f, undefined, { media: true }),
              file = await png();
            await f.service.attachment(f.user, f.org, job.id, file);
            await f.service.commit(f.user, f.org, job.id, job.contentHash);
            await f.tick();
            const signals: AbortSignal[] = [];
            const hanging = {
              read(ref: string, signal?: AbortSignal) {
                if (operation === 'read') {
                  if (signal) signals.push(signal);
                  return new Promise<Buffer>(() => undefined);
                }
                return f.storage.read(ref, signal);
              },
              store(ref: string, bytes: Buffer, contentType: string, signal?: AbortSignal) {
                if (operation === 'store') {
                  if (signal) signals.push(signal);
                  return new Promise<string>(() => undefined);
                }
                return f.storage.store(ref, bytes, contentType, signal);
              },
              remove: (ref: string) => f.storage.remove(ref),
            } as unknown as StorageService;
            (f.service as unknown as { durableStorage: StorageService }).durableStorage =
              boundedImportStorage(hanging, 30);
            const started = Date.now();
            await f.tick();
            assert.ok(Date.now() - started < 2000, 'raw object deadline bounds the database unit');
            const failed = await f.service.get(f.user, f.org, job.id);
            assert.equal(failed.status, 'blocked');
            assert.equal(failed.items[0].media[0].status, 'failed');
            assert.equal(await f.count('site_assets'), 0);
            assert.ok(signals.length > 0);
            assert.ok(signals.every((s) => s.aborted));
            await f.db.transaction(async (m) => {
              const [lock] = await m.query(
                "SELECT pg_try_advisory_xact_lock(hashtextextended('abonten-import-worker',0)) AS held",
              );
              assert.equal(lock.held, true, 'global worker lock released');
              await m.query('SELECT id FROM import_jobs WHERE id=$1 FOR UPDATE NOWAIT', [job.id]);
            });
            assert.equal((await f.service.cancel(f.user, f.org, job.id)).status, 'paused');
            const otherJob = await preview(f, ['TEST-002']),
              second = f.controlled();
            await second.service.commit(f.user, f.org, otherJob.id, otherJob.contentHash);
            await second.tick();
            await second.tick();
            assert.equal((await second.service.get(f.user, f.org, otherJob.id)).totals.created, 1);
            (f.service as unknown as { durableStorage: StorageService }).durableStorage =
              boundedImportStorage(f.storage, 1000);
            await f.service.commit(f.user, f.org, job.id, job.contentHash);
            await f.drain(job.id);
            assert.equal(await f.count('site_assets'), 1);
            second.service.onModuleDestroy();
          }),
      );

    it(
      'retains a late immutable object write without allowing its timed-out continuation to update the journal',
      { timeout: 10000 },
      async () =>
        fixture(async (f) => {
          const job = await preview(f, undefined, { media: true }),
            file = await png();
          await f.service.attachment(f.user, f.org, job.id, file);
          await f.service.commit(f.user, f.org, job.id, job.contentHash);
          await f.tick();
          let finishLate: (() => Promise<void>) | undefined, signalSeen: AbortSignal | undefined;
          const late = {
            read: (ref: string, signal?: AbortSignal) => f.storage.read(ref, signal),
            store(ref: string, bytes: Buffer, contentType: string, signal?: AbortSignal) {
              signalSeen = signal;
              return new Promise<string>((resolve) => {
                finishLate = async () => {
                  await f.storage.store(ref, bytes, contentType);
                  resolve(ref);
                };
              });
            },
            remove: (ref: string) => f.storage.remove(ref),
          } as unknown as StorageService;
          (f.service as unknown as { durableStorage: StorageService }).durableStorage =
            boundedImportStorage(late, 30);
          await f.tick();
          assert.ok(finishLate);
          assert.equal(signalSeen?.aborted, true);
          const before = await f.ds.query('SELECT status,asset_id,error FROM import_media');
          assert.equal(before[0].status, 'failed');
          await finishLate!();
          await new Promise((resolve) => setImmediate(resolve));
          assert.deepEqual(
            await f.ds.query('SELECT status,asset_id,error FROM import_media'),
            before,
          );
          assert.equal(await f.count('site_assets'), 0);
          assert.equal(f.stored.size, 1);
          (f.service as unknown as { durableStorage: StorageService }).durableStorage =
            boundedImportStorage(f.storage, 1000);
          await f.service.commit(f.user, f.org, job.id, job.contentHash);
          await f.drain(job.id);
          const [asset] = await f.ds.query('SELECT storage_ref FROM site_assets');
          assert.deepEqual(f.stored.get(asset.storage_ref), file.buffer);
        }),
    );

    it(
      'rechecks revoked access after staging I/O and requires authorized resume before creating inventory',
      { timeout: 10000 },
      async () =>
        fixture(async (f) => {
          const job = await preview(f, undefined, { media: true }),
            file = await png();
          let release: (() => Promise<void>) | undefined, markStarted: (() => void) | undefined;
          const started = new Promise<void>((resolve) => {
            markStarted = resolve;
          });
          const delayed = {
            read: (ref: string, signal?: AbortSignal) => f.storage.read(ref, signal),
            store(ref: string, bytes: Buffer, contentType: string) {
              markStarted!();
              return new Promise<string>((resolve) => {
                release = async () => {
                  await f.storage.store(ref, bytes, contentType);
                  resolve(ref);
                };
              });
            },
            remove: (ref: string) => f.storage.remove(ref),
          } as unknown as StorageService;
          (f.service as unknown as { durableStorage: StorageService }).durableStorage =
            boundedImportStorage(delayed, 2000);
          const pending = f.service.attachment(f.user, f.org, job.id, file);
          const rejected = assert.rejects(pending, /membership|session|required/i);
          await started;
          await f.ds.query(
            "UPDATE memberships SET status='revoked' WHERE user_id=$1 AND organization_id=$2",
            [f.user.userId, f.org],
          );
          await release!();
          await rejected;
          assert.equal((await f.ds.query('SELECT status FROM import_media'))[0].status, 'missing');
          assert.equal(await f.count('site_assets'), 0);
          assert.equal(await f.count('billboard_sites'), 0);
          await assert.rejects(f.service.commit(f.user, f.org, job.id, job.contentHash));
          await f.ds.query(
            "INSERT INTO memberships(user_id,organization_id,role,status) VALUES($1,$2,'inventory_manager','active')",
            [f.other.userId, f.org],
          );
          const colleague = { ...f.other, activeOrgId: f.org },
            restarted = f.controlled();
          await restarted.service.commit(colleague, f.org, job.id, job.contentHash);
          for (let i = 0; i < 3; i++) await restarted.tick();
          assert.equal(
            (await restarted.service.get(colleague, f.org, job.id)).items[0].media[0].status,
            'attached',
          );
          assert.equal(await f.count('billboard_sites'), 1);
          restarted.service.onModuleDestroy();
        }),
    );

    it('fails closed on an old schema instead of applying migrations or writing inventory', async () =>
      fixture(async (f) => {
        assert.equal(
          (
            await f.ds.query(
              "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='billboard_sites' AND column_name='media_requirements_version'",
            )
          )[0].n,
          0,
        );
        await assert.rejects(
          f.service.preview(f.user, f.org, workbook()),
          /unavailable on this release/,
        );
        assert.equal(await f.count('import_jobs'), 0);
        assert.equal(await f.count('billboard_sites'), 0);
      }, true));

    it(
      'recovers a worker killed after parent insertion without partial inventory or a stuck claim',
      { timeout: 20000 },
      async () =>
        fixture(async (f) => {
          const job = await preview(f);
          await f.service.commit(f.user, f.org, job.id, job.contentHash);
          await f.ds
            .query(`CREATE FUNCTION synthetic_pause_face() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(15); RETURN NEW; END $$;
      CREATE TRIGGER synthetic_pause_face BEFORE INSERT ON site_faces FOR EACH ROW EXECUTE FUNCTION synthetic_pause_face()`);
          const childSource = `require('reflect-metadata'); const {DataSource}=require('typeorm');
      const {ENTITIES}=require(${JSON.stringify(join(__dirname, '../../common/entities'))});
      const {DatabaseService}=require(${JSON.stringify(join(__dirname, '../../common/database.service'))});
      const {CapabilityResolverService}=require(${JSON.stringify(join(__dirname, '../../capabilities/capability-resolver.service'))});
      const {InventoryImportService}=require(${JSON.stringify(join(__dirname, 'import.service'))});
      const ds=new DataSource({type:'postgres',url:process.env.POSTGRES_INTEGRATION_URL,entities:ENTITIES,extra:{options:'-c search_path='+process.env.IMPORT_TEST_SCHEMA+',public',application_name:'abonten_import_crash_fixture'}});
      ds.initialize().then(async()=>{const s=new InventoryImportService(new DatabaseService(ds),new CapabilityResolverService(),{});await s.tick();await ds.destroy();}).catch(()=>process.exit(2));`;
          const child = spawn(process.execPath, ['-e', childSource], {
            cwd: join(__dirname, '../../..'),
            env: { ...process.env, IMPORT_TEST_SCHEMA: f.schema },
            stdio: 'ignore',
          });
          try {
            let sleeping = false;
            for (let i = 0; i < 100; i++) {
              const rows = await f.ds.query(
                "SELECT 1 FROM pg_stat_activity WHERE application_name='abonten_import_crash_fixture' AND query LIKE '%INSERT INTO%site_faces%'",
              );
              if (rows.length) {
                sleeping = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            assert.equal(sleeping, true, 'child worker reached the after-parent failpoint');
            const closed = new Promise<void>((resolve) => child.once('exit', () => resolve()));
            child.kill('SIGKILL');
            await closed;
            await f.ds.query(
              'DROP TRIGGER synthetic_pause_face ON site_faces; DROP FUNCTION synthetic_pause_face()',
            );
            for (const table of [
              'billboard_sites',
              'site_faces',
              'rate_cards',
              'import_code_claims',
            ])
              assert.equal(await f.count(table), 0, table);
            assert.equal(
              (await f.ds.query('SELECT status FROM import_jobs WHERE id=$1', [job.id]))[0].status,
              'queued',
            );
            const restarted = f.controlled();
            await restarted.tick();
            await restarted.tick();
            assert.equal(await f.count('billboard_sites'), 1);
            assert.equal(await f.count('site_faces'), 1);
            restarted.service.onModuleDestroy();
          } finally {
            child.kill('SIGKILL');
          }
        }),
    );
  },
);
