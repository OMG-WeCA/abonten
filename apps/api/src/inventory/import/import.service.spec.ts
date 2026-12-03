import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import {
  InventoryImportService,
  importErrorCsv,
  normalizedCode,
  boundedImportStorage,
} from './import.service';
import { CapabilityResolverService } from '../../capabilities/capability-resolver.service';
import type { DatabaseService } from '../../common/database.service';
import type { StorageService } from '../../common/storage.service';
import { Capability } from '../../capabilities/capability.enum';
const user = {
  userId: '11111111-1111-4111-8111-111111111111',
  email: 'qa@example.invalid',
  sessionVersion: 2,
};
const org = '22222222-2222-4222-8222-222222222222';
function fixture(change: Record<string, unknown> = {}, overrides: unknown[] = []) {
  const record = {
    user_status: 'active',
    org_status: 'active',
    membership_status: 'active',
    type: 'media_partner',
    session_version: 2,
    role: 'inventory_manager',
    ...change,
  };
  const query = async (sql: string) =>
    sql.includes('user_capability_overrides') ? overrides : [record];
  return new InventoryImportService(
    { repo: async () => ({ query }) } as unknown as DatabaseService,
    new CapabilityResolverService(),
    {} as StorageService,
  );
}
test('permissions are re-evaluated from current active membership, user, org, session and overrides', async () => {
  await fixture().authorize(user, org);
  for (const patch of [
    { user_status: 'suspended' },
    { org_status: 'suspended' },
    { membership_status: 'revoked' },
    { type: 'agency' },
    { session_version: 3 },
    { role: 'field_operator' },
  ])
    await assert.rejects(fixture(patch).authorize(user, org), ForbiddenException);
  await assert.rejects(
    fixture({}, [{ capability: Capability.INVENTORY_BULK_IMPORT, action: 'revoke' }]).authorize(
      user,
      org,
    ),
    ForbiddenException,
  );
  await assert.rejects(fixture().authorize(user, ''), ForbiddenException);
});
test('readiness requires importer migration and existing live media evidence without newer publication schema', async () => {
  await assert.rejects(
    fixture().assertReady({ query: async () => [{ jobs: true, compatible: false }] } as never),
    ServiceUnavailableException,
  );
  await assert.rejects(
    fixture().assertReady({ query: async () => [{ jobs: false, compatible: true }] } as never),
    ServiceUnavailableException,
  );
  let readinessSql = '';
  await fixture().assertReady({
    query: async (sql: string) => {
      readinessSql = sql;
      return [{ jobs: true, compatible: true }];
    },
  } as never);
  assert.match(readinessSql, /protect_imported_site_code/);
  assert.match(readinessSql, /site_assets_operation_unique/);
  assert.match(readinessSql, /content_sha256/);
  assert.doesNotMatch(readinessSql, /media_requirements_version/);
});
test('CSV report escapes cells, quotes and formula prefixes after whitespace/control characters', () => {
  const csv = importErrorCsv([
    {
      sheet: 'Sites',
      row: 2,
      field: 'code',
      severity: 'error',
      code: 'bad',
      message: '\t =HYPERLINK("https://example.invalid")\r\nnext',
    },
  ]);
  assert.match(csv, /"' {2}=HYPERLINK\(""https:\/\/example.invalid""\) {2}next"/);
  assert.equal(csv.split('\r\n').length, 2);
  for (const prefix of ['=', '+', '-', '@'])
    assert.match(
      importErrorCsv([
        {
          sheet: prefix + 'malicious',
          row: 2,
          field: 'x',
          severity: 'error',
          code: 'bad',
          message: 'x',
        },
      ]),
      /\r\n"'/,
    );
});
test('normalized references preserve leading zeroes while comparing trim and case consistently', () => {
  assert.equal(normalizedCode('  Ab-001 '), 'ab-001');
  assert.notEqual(normalizedCode('001'), normalizedCode('1'));
});

test('storage deadline aborts stalled external calls and ignores late completions', async () => {
  let aborted = false;
  let resolveLate: (value: Buffer) => void = () => undefined;
  const raw = {
    read: (_ref: string, signal?: AbortSignal) =>
      new Promise<Buffer>((resolve) => {
        resolveLate = resolve;
        signal?.addEventListener('abort', () => {
          aborted = true;
        });
      }),
  } as unknown as StorageService;
  const bounded = boundedImportStorage(raw, 20);
  await assert.rejects(bounded.read('generated/ref'), ServiceUnavailableException);
  assert.equal(aborted, true);
  resolveLate(Buffer.from('late immutable bytes'));
  await new Promise((resolve) => setTimeout(resolve, 5));
  const immediate = boundedImportStorage(
    { read: async () => Buffer.from('ok') } as unknown as StorageService,
    100,
  );
  assert.equal((await immediate.read('generated/ref')).toString(), 'ok');
});
