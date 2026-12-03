import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../auth/authenticated-user';
import { AuditLogEntity } from '../../common/entities/audit-log.entity';
import { UserEntity } from '../../auth/entities/user.entity';
import { CapabilityResolverService } from '../../capabilities/capability-resolver.service';
import { Capability } from '../../capabilities/capability.enum';
import type { OrganizationRole } from '../../capabilities/organization-roles';
import { DatabaseService } from '../../common/database.service';
import { StorageService } from '../../common/storage.service';
import { InventoryService } from '../inventory.service';
import { InventoryMediaService, photoEvidence } from '../inventory-media.service';
import { validateInventoryMedia, type MediaFile } from '../inventory-media-validation';
import { IMPORT_CONTRACT_VERSION, safeImportFileName, type ParsedImport } from './import-contract';

type PlanSite = ParsedImport['sites'][number];
type Issue = ParsedImport['issues'][number];
type Query = Pick<EntityManager, 'query'>;
interface JobRow {
  id: string;
  organization_id: string;
  actor_user_id: string;
  actor_session_version: number;
  version: string;
  file_name: string;
  content_hash: string;
  status: string;
  issues: Issue[];
  created_at: Date;
  plan: ParsedImport;
}
interface ItemRow {
  id: string;
  job_id: string;
  code: string;
  normalized_code: string;
  row_number: number;
  plan: PlanSite;
  status: string;
  site_id: string | null;
  error: string | null;
}
interface MediaRow {
  id: string;
  item_id: string;
  row_number: number;
  file_name: string;
  kind: string;
  metadata: { capturedAt?: string; missingMetadataReason?: string };
  status: string;
  storage_ref: string | null;
  content_sha256: string | null;
  content_type: string | null;
  byte_size: number | null;
  asset_id: string | null;
  error: string | null;
  staging_token: string | null;
  site_id?: string;
}
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MEDIA_QUOTA = 500 * 1024 * 1024;
const REQUIRED = [
  Capability.INVENTORY_BULK_IMPORT,
  Capability.INVENTORY_CREATE,
  Capability.INVENTORY_EDIT,
];
let parsing = false;
export const normalizedCode = (value: string) => value.trim().toLowerCase();
export const safeImportWorkbookName = (name: string) =>
  name.length <= 180 &&
  /\.xlsx$/i.test(name) &&
  !name.includes('..') &&
  !name.includes('/') &&
  !name.includes('\\') &&
  Array.from(name).every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127);
const sha = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');

/** XLSX work is isolated from the HTTP event loop and terminated at its budget. */
export async function parseBoundedWorkbook(buffer: Buffer): Promise<ParsedImport> {
  if (!buffer.length || buffer.length > IMPORT_MAX_BYTES)
    throw new BadRequestException('Choose a nonempty XLSX workbook up to 5 MiB.');
  if (parsing) throw new ServiceUnavailableException('A workbook is being checked. Retry shortly.');
  parsing = true;
  try {
    return await new Promise<ParsedImport>((resolve, reject) => {
      const worker = new Worker(
        `const {parentPort,workerData}=require('node:worker_threads');
         require(workerData.reflect);
         Promise.resolve(require(workerData.module).parseImportWorkbook(Buffer.from(workerData.bytes)))
         .then(value=>parentPort.postMessage({value}),error=>{
           const versionErrors = [
             'Unsupported Abonten import template version.',
             'Unsupported Abonten import template version. Download the v2 template for this portal.'
           ];
           parentPort.postMessage({error:true,code:versionErrors.includes(error?.message)?'template_version':undefined});
         });`,
        {
          eval: true,
          workerData: {
            module: join(__dirname, 'import-workbook.js'),
            reflect: require.resolve('reflect-metadata'),
            bytes: buffer,
          },
          resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
        },
      );
      let finished = false;
      const finish = async (error?: Error, result?: ParsedImport) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        await worker.terminate();
        if (error) reject(error);
        else resolve(result!);
      };
      const timer = setTimeout(
        () =>
          void finish(
            new BadRequestException('Workbook checking timed out. Reduce the workbook and retry.'),
          ),
        15_000,
      );
      worker.once(
        'message',
        (message: { value?: ParsedImport; error?: boolean; code?: string }) => {
          void finish(
            message.error || !message.value
              ? new BadRequestException(
                  message.code === 'template_version'
                    ? 'This workbook uses an unsupported import contract. Download the current v2 template for this portal.'
                    : 'The workbook is malformed or unsupported. Use the import template and remove active content.',
                )
              : undefined,
            message.value,
          );
        },
      );
      worker.once(
        'error',
        () => void finish(new BadRequestException('The workbook could not be checked safely.')),
      );
      worker.once('exit', () => {
        if (!finished)
          void finish(
            new BadRequestException('Workbook checking stopped. Retry with a smaller file.'),
          );
      });
    });
  } finally {
    parsing = false;
  }
}

/** CSV is deliberately inert even when untrusted messages start with formula syntax. */
export function importErrorCsv(
  issues: Array<{
    sheet: string;
    row: number;
    field: string;
    severity: string;
    code: string;
    message: string;
  }>,
): string {
  const cell = (value: unknown) => {
    // eslint-disable-next-line no-control-regex -- remove untrusted control bytes before CSV escaping
    let text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ');
    if (/^\s*[=+\-@]/u.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return (
    '\ufeff' +
    [
      ['sheet', 'row', 'field', 'severity', 'code', 'message'],
      ...issues.map((i) => [i.sheet, i.row, i.field, i.severity, i.code, i.message]),
    ]
      .map((row) => row.map(cell).join(','))
      .join('\r\n')
  );
}

/** Only external storage calls are raced. A late immutable object completion has
 * no continuation that can write to a released database transaction. The intent
 * stays journalled and referenced bytes are never deleted on uncertain outcomes. */
export function boundedImportStorage(storage: StorageService, timeoutMs = 15_000): StorageService {
  const operation = <T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = new AbortController();
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        controller.abort();
        reject(
          new ServiceUnavailableException(
            'Media storage timed out. The original intent is preserved; retry after storage recovers.',
          ),
        );
      }, timeoutMs);
      Promise.resolve()
        .then(() => work(controller.signal))
        .then(
          (value) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(value);
            }
          },
          (error: unknown) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(error);
            }
          },
        );
    });
  };
  const bounded = Object.create(storage) as StorageService;
  bounded.read = (ref: string) => operation((signal) => storage.read(ref, signal));
  bounded.store = (ref: string, bytes: Buffer, contentType: string) =>
    operation((signal) => storage.store(ref, bytes, contentType, signal));
  return bounded;
}

@Injectable()
export class InventoryImportService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private active = false;
  private stopped = false;
  private readonly durableStorage: StorageService;
  constructor(
    private readonly db: DatabaseService,
    private readonly resolver: CapabilityResolverService,
    private readonly storage: StorageService,
  ) {
    this.durableStorage = boundedImportStorage(storage);
  }

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), 1000);
    this.timer.unref();
    void this.tick();
  }
  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }
  private async query(): Promise<Query> {
    return await this.db.repo(UserEntity);
  }

  async assertReady(q?: Query): Promise<void> {
    q ??= await this.query();
    const rows = await q.query(`SELECT (to_regclass('import_jobs') IS NOT NULL
        AND to_regclass('import_items') IS NOT NULL AND to_regclass('import_media') IS NOT NULL
        AND to_regclass('import_code_claims') IS NOT NULL
        AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('billboard_sites')
          AND tgname='protect_imported_site_code' AND tgenabled IN ('O','A'))) AS jobs,
      (NOT EXISTS (
        SELECT 1 FROM (VALUES
          ('site_assets','media_type'),('site_assets','content_type'),('site_assets','byte_size'),
          ('site_assets','width'),('site_assets','height'),('site_assets','duration_seconds'),
          ('site_assets','metadata'),('site_assets','client_request_id'),('site_assets','content_sha256'),
          ('billboard_sites','client_request_id'),('billboard_sites','media_requirements_version')
        ) AS required(table_name,column_name)
        WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c
          WHERE c.table_schema=current_schema() AND c.table_name=required.table_name
            AND c.column_name=required.column_name))
        AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('site_assets_operation_unique')
          AND indisunique AND indisvalid)) AS compatible`);
    if (!rows[0]?.jobs || !rows[0]?.compatible)
      throw new ServiceUnavailableException(
        'Bulk import is unavailable on this release. An operator must install its reviewed schema and compatible application release.',
      );
  }

  async authorize(user: AuthenticatedUser, orgId: string | undefined, q?: Query): Promise<void> {
    q ??= await this.query();
    if (!orgId) throw new ForbiddenException('Choose your media-partner organization.');
    const rows = await q.query(
      `SELECT u.status AS user_status,u.session_version,o.status AS org_status,o.type,m.role,m.status AS membership_status
      FROM users u JOIN memberships m ON m.user_id=u.id::text JOIN organizations o ON o.id::text=m.organization_id
      WHERE u.id::text=$1 AND o.id::text=$2 AND m.status='active'`,
      [user.userId, orgId],
    );
    const a = rows[0];
    if (
      rows.length !== 1 ||
      !a ||
      a.user_status !== 'active' ||
      a.org_status !== 'active' ||
      a.membership_status !== 'active' ||
      a.type !== 'media_partner' ||
      a.session_version !== user.sessionVersion
    )
      throw new ForbiddenException(
        'Your active media-partner membership and session are required. Sign in again or ask an organization administrator.',
      );
    const overrides = await q.query(
      'SELECT capability,action FROM user_capability_overrides WHERE user_id=$1 AND organization_id=$2',
      [user.userId, orgId],
    );
    const caps = this.resolver.resolveScoped(a.role as OrganizationRole, overrides, a.type);
    if (!REQUIRED.every((cap) => caps.has(cap)))
      throw new ForbiddenException(
        'Bulk import, inventory create and inventory edit permissions are required.',
      );
  }

  async preview(user: AuthenticatedUser, orgId: string, file: MediaFile) {
    await this.authorize(user, orgId);
    await this.assertReady();
    if (!safeImportWorkbookName(file.originalname))
      throw new BadRequestException('Choose the XLSX import template.');
    const plan = await parseBoundedWorkbook(file.buffer);
    const id = await this.db.transaction(async (m) => {
      await this.authorize(user, orgId, m);
      await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        'import-preview:' + orgId,
      ]);
      const found = await m.query(
        'SELECT id,status,issues FROM import_jobs WHERE organization_id=$1 AND content_hash=$2 FOR UPDATE',
        [orgId, plan.contentHash],
      );
      if (found[0]) {
        // Re-upload is a deliberate request to revisit the same immutable plan.
        // Restore its journal; never manufacture a second import or lose IDs.
        if (found[0].status === 'archived') {
          const work = await m.query(
            `SELECT EXISTS(SELECT 1 FROM import_items WHERE job_id=$1 AND status<>'created')
            OR EXISTS(SELECT 1 FROM import_media a JOIN import_items i ON i.id=a.item_id WHERE i.job_id=$1 AND a.status<>'attached' AND a.storage_ref IS NOT NULL) AS pending`,
            [found[0].id],
          );
          const pending =
            work[0].pending || (found[0].issues as Issue[]).some((i) => i.severity === 'error');
          if (pending) {
            const counts = await m.query(
              "SELECT count(*)::int AS n FROM import_jobs WHERE organization_id=$1 AND status NOT IN ('completed','archived')",
              [orgId],
            );
            if (counts[0].n >= 10)
              throw new ConflictException(
                'Archive or finish another import before restoring this unfinished one.',
              );
          }
          await m.query(
            'UPDATE import_jobs SET status=$2,updated_at=CURRENT_TIMESTAMP WHERE id=$1',
            [found[0].id, pending ? 'preview' : 'completed'],
          );
          await this.audit(m, user, orgId, found[0].id, 'inventory.import.restored', {});
        }
        return found[0].id as string;
      }
      const counts = await m.query(
        "SELECT count(*)::int AS n FROM import_jobs WHERE organization_id=$1 AND status NOT IN ('completed','archived')",
        [orgId],
      );
      if (counts[0].n >= 10)
        throw new ConflictException(
          'This organization already has 10 unfinished imports. Complete or resolve them before starting another.',
        );
      const jobId = randomUUID();
      await m.query(
        `INSERT INTO import_jobs(id,organization_id,actor_user_id,actor_session_version,version,file_name,file_hash,content_hash,plan,issues,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,'preview')`,
        [
          jobId,
          orgId,
          user.userId,
          user.sessionVersion,
          plan.version,
          file.originalname,
          sha(file.buffer),
          plan.contentHash,
          JSON.stringify(plan),
          JSON.stringify(plan.issues),
        ],
      );
      const seen = new Set<string>();
      for (const site of plan.sites) {
        const normalized = normalizedCode(site.code);
        if (seen.has(normalized)) continue; // Validation errors remain visible; invalid plans cannot commit.
        seen.add(normalized);
        const itemId = randomUUID();
        await m.query(
          `INSERT INTO import_items(id,job_id,code,normalized_code,row_number,plan,status) VALUES($1,$2,$3,$4,$5,$6::jsonb,'pending')`,
          [itemId, jobId, site.code, normalized, site.row, JSON.stringify(site)],
        );
        const files = new Set<string>();
        for (const media of site.media) {
          if (files.has(media.fileName)) continue;
          files.add(media.fileName);
          await m.query(
            `INSERT INTO import_media(id,item_id,row_number,file_name,kind,metadata,status) VALUES($1,$2,$3,$4,$5,$6::jsonb,'missing')`,
            [
              randomUUID(),
              itemId,
              media.row,
              media.fileName,
              media.kind,
              JSON.stringify({
                capturedAt: media.capturedAt,
                missingMetadataReason: media.missingMetadataReason,
              }),
            ],
          );
        }
      }
      await this.audit(m, user, orgId, jobId, 'inventory.import.previewed', {
        version: plan.version,
        sites: plan.sites.length,
        contentHash: plan.contentHash,
      });
      return jobId;
    });
    return this.get(user, orgId, id);
  }

  async list(user: AuthenticatedUser, orgId: string) {
    await this.authorize(user, orgId);
    await this.assertReady();
    const q = await this.query();
    const rows = await q.query(
      `SELECT j.id,j.status,j.version,j.file_name,j.created_at,j.content_hash,
      count(i.id)::int AS sites,count(i.id) FILTER(WHERE i.status='created')::int AS created,
      count(i.id) FILTER(WHERE i.status='failed')::int AS failed,count(i.id) FILTER(WHERE i.status='pending')::int AS pending
      FROM import_jobs j LEFT JOIN import_items i ON i.job_id=j.id
      WHERE j.organization_id=$1 GROUP BY j.id ORDER BY j.created_at DESC LIMIT 50`,
      [orgId],
    );
    return {
      items: rows.map((r: Record<string, unknown>) => ({
        id: r.id,
        status: r.status,
        version: r.version,
        fileName: r.file_name,
        createdAt: r.created_at,
        contentHash: r.content_hash,
        totals: { sites: r.sites, created: r.created, failed: r.failed, pending: r.pending },
        issues: [],
        items: [],
        canCommit: false,
      })),
    };
  }
  private async job(q: Query, orgId: string, id: string, lock = false): Promise<JobRow> {
    const rows = await q.query(
      `SELECT * FROM import_jobs WHERE id=$1 AND organization_id=$2${lock ? ' FOR UPDATE' : ''}`,
      [id, orgId],
    );
    if (!rows[0]) throw new NotFoundException('Import not found.');
    return rows[0];
  }
  private async conflicts(q: Query, job: JobRow): Promise<Issue[]> {
    const rows = await q.query(
      `SELECT i.row_number,i.code FROM import_items i WHERE i.job_id=$1 AND i.status <> 'created' AND (
      EXISTS(SELECT 1 FROM billboard_sites s WHERE s.organization_id=$2 AND lower(btrim(s.code))=i.normalized_code)
      OR EXISTS(SELECT 1 FROM import_code_claims c WHERE c.organization_id=$2 AND c.normalized_code=i.normalized_code AND c.request_id<>i.id::text))`,
      [job.id, job.organization_id],
    );
    const issues: Issue[] = rows.map((r: { row_number: number; code: string }) => ({
      sheet: 'Sites',
      row: r.row_number,
      field: 'code',
      severity: 'error' as const,
      code: 'existing_code',
      message:
        'This site code already exists or is claimed by another import. Existing inventory will not be overwritten.',
    }));
    const markets = await q.query(
      `SELECT i.row_number FROM import_items i WHERE i.job_id=$1 AND i.status<>'created'
      AND i.plan->'site'->>'marketId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM markets m
      WHERE m.id::text=i.plan->'site'->>'marketId' AND m.country=i.plan->'site'->>'country')`,
      [job.id],
    );
    for (const row of markets)
      issues.push({
        sheet: 'Sites',
        row: row.row_number,
        field: 'marketId',
        severity: 'error',
        code: 'market_reference',
        message:
          'Choose an existing market ID belonging to the declared country, or leave it blank.',
      });
    return issues;
  }
  async get(user: AuthenticatedUser, orgId: string, id: string) {
    await this.authorize(user, orgId);
    await this.assertReady();
    const q = await this.query();
    const job = await this.job(q, orgId, id);
    const rows: ItemRow[] = await q.query(
      'SELECT * FROM import_items WHERE job_id=$1 ORDER BY row_number',
      [id],
    );
    const media: MediaRow[] = await q.query(
      'SELECT m.* FROM import_media m JOIN import_items i ON i.id=m.item_id WHERE i.job_id=$1 ORDER BY m.row_number',
      [id],
    );
    const conflicts = await this.conflicts(q, job);
    const issues: Issue[] = [...job.issues, ...conflicts];
    if (
      job.status === 'blocked' &&
      !rows.some((item) => item.error) &&
      !media.some((asset) => asset.error)
    )
      issues.push({
        sheet: 'Workbook',
        row: 0,
        field: '',
        severity: 'warning',
        code: 'execution_paused',
        message:
          'Processing is paused. An authorized inventory user can resume after checking access and the preview.',
      });
    for (const item of rows)
      if (item.error)
        issues.push({
          sheet: 'Sites',
          row: item.row_number,
          field: 'code',
          severity: 'error',
          code: 'execution_failed',
          message: item.error,
        });
    for (const asset of media) {
      if (asset.status === 'missing')
        issues.push({
          sheet: 'Media',
          row: asset.row_number,
          field: 'fileName',
          severity: 'warning',
          code: 'missing_file',
          message: 'File not uploaded. The site will remain an incomplete draft.',
        });
      if (asset.error)
        issues.push({
          sheet: 'Media',
          row: asset.row_number,
          field: 'fileName',
          severity: 'warning',
          code: 'media_failed',
          message: asset.error,
        });
    }
    return {
      id: job.id,
      status: job.status,
      version: job.version,
      fileName: job.file_name,
      createdAt: job.created_at,
      contentHash: job.content_hash,
      issues,
      items: rows.map((item) => ({
        id: item.id,
        code: item.code,
        name: item.plan.site.name,
        row: item.row_number,
        status: item.status,
        siteId: item.site_id ?? undefined,
        error: item.error ?? undefined,
        faces: item.plan.faces.length,
        rates: item.plan.rates.length,
        media: media
          .filter((a) => a.item_id === item.id)
          .map((a) => ({
            row: a.row_number,
            fileName: a.file_name,
            kind: a.kind,
            status: a.status,
            error: a.error ?? undefined,
          })),
      })),
      totals: {
        sites: rows.length,
        created: rows.filter((i) => i.status === 'created').length,
        failed: rows.filter((i) => i.status === 'failed').length,
        pending: rows.filter((i) => i.status === 'pending').length,
      },
      canCommit:
        !job.issues.some((i) => i.severity === 'error') &&
        !conflicts.length &&
        !['queued', 'archived'].includes(job.status) &&
        (rows.some((i) => i.status !== 'created') ||
          media.some((a) => a.status !== 'attached' && a.storage_ref !== null)),
    };
  }
  async commit(user: AuthenticatedUser, orgId: string, id: string, expectedContentHash: string) {
    await this.authorize(user, orgId);
    await this.assertReady();
    await this.db.transaction(async (m) => {
      await this.authorize(user, orgId, m);
      const job = await this.job(m, orgId, id, true);
      if (job.status === 'archived')
        throw new ConflictException('Archived imports cannot be resumed. Create a new preview.');
      if (job.version !== IMPORT_CONTRACT_VERSION)
        throw new ConflictException(
          'This import contract is not supported by the current application release.',
        );
      if (job.content_hash !== expectedContentHash)
        throw new ConflictException('The preview changed. Reload it before creating drafts.');
      if (job.issues.some((i) => i.severity === 'error') || (await this.conflicts(m, job)).length)
        throw new ConflictException(
          'Resolve the workbook or site-code errors before creating drafts. Upload a corrected workbook for a new preview.',
        );
      if (job.status === 'queued') return;
      await m.query(
        "UPDATE import_items SET status='pending',error=NULL WHERE job_id=$1 AND status='failed'",
        [id],
      );
      await m.query(
        "UPDATE import_media SET status='staged',error=NULL WHERE item_id IN(SELECT id FROM import_items WHERE job_id=$1) AND status='failed' AND storage_ref IS NOT NULL",
        [id],
      );
      await m.query(
        "UPDATE import_jobs SET status='queued',actor_user_id=$2,actor_session_version=$3,updated_at=CURRENT_TIMESTAMP WHERE id=$1",
        [id, user.userId, user.sessionVersion],
      );
      await this.audit(m, user, orgId, id, 'inventory.import.committed', {
        contentHash: job.content_hash,
      });
    });
    void this.tick();
    return this.get(user, orgId, id);
  }
  async cancel(user: AuthenticatedUser, orgId: string, id: string) {
    await this.authorize(user, orgId);
    await this.assertReady();
    await this.db.transaction(async (m) => {
      await this.authorize(user, orgId, m);
      const job = await this.job(m, orgId, id, true);
      if (!['completed', 'archived'].includes(job.status))
        await m.query(
          "UPDATE import_jobs SET status='paused',updated_at=CURRENT_TIMESTAMP WHERE id=$1",
          [id],
        );
      if (!['completed', 'archived'].includes(job.status))
        await this.audit(m, user, orgId, id, 'inventory.import.paused', {});
    });
    return this.get(user, orgId, id);
  }
  async discard(user: AuthenticatedUser, orgId: string, id: string) {
    await this.authorize(user, orgId);
    await this.assertReady();
    await this.db.transaction(async (m) => {
      await this.authorize(user, orgId, m);
      const job = await this.job(m, orgId, id, true);
      if (job.status === 'queued')
        throw new ConflictException('Pause the import before archiving it.');
      if (job.status === 'archived') return;
      await m.query(
        "UPDATE import_jobs SET status='archived',updated_at=CURRENT_TIMESTAMP WHERE id=$1",
        [id],
      );
      await this.audit(m, user, orgId, id, 'inventory.import.archived', {});
    });
    return this.get(user, orgId, id);
  }
  async errors(user: AuthenticatedUser, orgId: string, id: string) {
    return importErrorCsv((await this.get(user, orgId, id)).issues);
  }

  async attachment(user: AuthenticatedUser, orgId: string, id: string, file: MediaFile) {
    await this.authorize(user, orgId);
    await this.assertReady();
    if (!safeImportFileName(file.originalname))
      throw new BadRequestException(
        'Use the exact simple filename from the Media sheet; paths and URLs are not accepted.',
      );
    const q = await this.query();
    await this.job(q, orgId, id);
    const matches: Array<MediaRow & { plan: PlanSite }> = await q.query(
      'SELECT m.*,i.plan FROM import_media m JOIN import_items i ON i.id=m.item_id WHERE i.job_id=$1 AND m.file_name=$2',
      [id, file.originalname],
    );
    if (matches.length !== 1)
      throw new BadRequestException(
        'The filename must match exactly one Media row in this import.',
      );
    const target = matches[0];
    const video = target.kind === 'board_video';
    const validated = await validateInventoryMedia(file, video);
    photoEvidence(validated, { ...target.metadata, captureMethod: 'uploaded' }, target.plan.site);
    const digest = sha(file.buffer);
    const ref = `import-media/${orgId}/${id}/${target.id}/${digest}.${validated.extension}`;
    const token = randomUUID();
    const attached = await this.db.transaction(async (m) => {
      await this.authorize(user, orgId, m);
      const job = await this.job(m, orgId, id, true);
      if (job.status === 'archived')
        throw new ConflictException('Archived imports cannot accept files.');
      if (job.status === 'queued')
        throw new ConflictException('Pause this import before adding media, then resume it.');
      const rows: MediaRow[] = await m.query('SELECT * FROM import_media WHERE id=$1 FOR UPDATE', [
        target.id,
      ]);
      const row = rows[0];
      if (
        row.content_sha256 &&
        (row.content_sha256 !== digest || row.content_type !== validated.contentType)
      )
        throw new ConflictException(
          'This Media row already belongs to different bytes. Upload a corrected workbook with a different filename.',
        );
      if (row.status === 'attached') return true;
      const usage = await m.query(
        'SELECT COALESCE(sum(m.byte_size),0)::bigint AS n FROM import_media m JOIN import_items i ON i.id=m.item_id WHERE i.job_id=$1 AND m.id<>$2',
        [id, target.id],
      );
      if (Number(usage[0].n) + file.buffer.length > IMPORT_MEDIA_QUOTA)
        throw new BadRequestException(
          'Media for one import is limited to 500 MiB. Split the workbook.',
        );
      await m.query(
        `UPDATE import_media SET storage_ref=$2,content_sha256=$3,content_type=$4,byte_size=$5,staging_token=$6,status='missing',error=NULL WHERE id=$1`,
        [target.id, ref, digest, validated.contentType, file.buffer.length, token],
      );
      return false;
    });
    if (attached) return this.get(user, orgId, id);
    try {
      await this.durableStorage.store(ref, file.buffer, validated.contentType);
      if (sha(await this.durableStorage.read(ref)) !== digest)
        throw new Error('Stored bytes differ');
      await this.db.transaction(async (m) => {
        await this.authorize(user, orgId, m);
        const job = await this.job(m, orgId, id, true);
        if (job.status === 'archived')
          throw new ConflictException(
            'Import was archived while uploading. Its recorded staging intent is retained.',
          );
        await m.query(
          "UPDATE import_media SET status='staged',error=NULL WHERE id=$1 AND staging_token=$2 AND status<>'attached'",
          [target.id, token],
        );
      });
    } catch (error) {
      // Intent and bytes are retained. A lost commit acknowledgement is reconciled
      // from the row; no catch path deletes possibly referenced evidence.
      await (
        await this.query()
      )
        .query(
          "UPDATE import_media SET error=$3 WHERE id=$1 AND staging_token=$2 AND status NOT IN('staged','attached')",
          [
            target.id,
            token,
            'File persistence was interrupted. Upload the same file again to verify and resume.',
          ],
        )
        .catch(() => undefined);
      if (error instanceof ForbiddenException) throw error;
      throw new ServiceUnavailableException(
        'File persistence was interrupted. Keep the original file and retry the same upload.',
      );
    }
    return this.get(user, orgId, id);
  }

  /** One worker per process, and one active aggregate across API processes. Queue state is entirely durable. */
  async tick(): Promise<void> {
    if (this.active || this.stopped) return;
    this.active = true;
    let selected: { job: JobRow; item?: ItemRow; media?: MediaRow } | undefined;
    try {
      await this.assertReady();
      await this.db.transaction(async (m) => {
        await m.query("SET LOCAL lock_timeout='3s'");
        await m.query("SET LOCAL statement_timeout='30s'");
        await m.query("SET LOCAL idle_in_transaction_session_timeout='45s'");
        const lock = await m.query(
          "SELECT pg_try_advisory_xact_lock(hashtextextended('abonten-import-worker',0)) AS held",
        );
        if (!lock[0].held) return;
        const jobs: JobRow[] = await m.query(
          "SELECT * FROM import_jobs WHERE status='queued' ORDER BY updated_at,created_at FOR UPDATE SKIP LOCKED LIMIT 1",
        );
        if (!jobs[0]) return;
        const job = jobs[0];
        selected = { job };
        if (job.version !== IMPORT_CONTRACT_VERSION)
          throw new ConflictException('Unsupported import contract version.');
        const user: AuthenticatedUser = {
          userId: job.actor_user_id,
          email: '',
          activeOrgId: job.organization_id,
          sessionVersion: job.actor_session_version,
        };
        await this.authorize(user, job.organization_id, m);
        const items: ItemRow[] = await m.query(
          "SELECT * FROM import_items WHERE job_id=$1 AND status='pending' ORDER BY row_number FOR UPDATE SKIP LOCKED LIMIT 1",
          [job.id],
        );
        const scoped = this.db.scoped(m);
        const inventory = new InventoryService(scoped, this.resolver, this.storage);
        if (items[0]) {
          const item = items[0];
          selected.item = item;
          await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
            job.organization_id + ':' + item.normalized_code,
          ]);
          const existing = await m.query(
            'SELECT id FROM billboard_sites WHERE organization_id=$1 AND (lower(btrim(code))=$2 OR client_request_id=$3)',
            [job.organization_id, item.normalized_code, item.id],
          );
          if (existing.length)
            throw new ConflictException(
              'Site code already exists. This importer never overwrites inventory.',
            );
          await m.query(
            'INSERT INTO import_code_claims(organization_id,normalized_code,request_id) VALUES($1,$2,$3)',
            [job.organization_id, item.normalized_code, item.id],
          );
          if (item.plan.site.marketId) {
            const markets = await m.query(
              'SELECT id FROM markets WHERE id::text=$1 AND country=$2 FOR KEY SHARE',
              [item.plan.site.marketId, item.plan.site.country],
            );
            if (markets.length !== 1)
              throw new BadRequestException('Market ID does not belong to the declared country.');
          }
          // All child services share exactly this EntityManager, including audit.
          const site = await inventory.createSite(
            job.organization_id,
            { ...item.plan.site, code: item.code, clientRequestId: item.id },
            { userId: user.userId, orgId: job.organization_id },
            { rejectReplay: true },
          );
          const unitStartedAt = Date.now();
          const budget = () => {
            if (Date.now() - unitStartedAt > 25_000)
              throw new BadRequestException(
                'This site has too many linked records to import in one bounded operation. Split or reduce its faces and rates.',
              );
          };
          const faceIds = new Map<string, string>();
          for (const face of item.plan.faces) {
            budget();
            const made = await inventory.addFace(user, job.organization_id, site.id, face.dto);
            faceIds.set(normalizedCode(face.dto.faceLabel), made.id);
          }
          for (const rate of item.plan.rates) {
            budget();
            const faceId = rate.faceLabel ? faceIds.get(normalizedCode(rate.faceLabel)) : undefined;
            if (rate.faceLabel && !faceId)
              throw new BadRequestException('Rate face reference is missing.');
            await inventory.createRateCard(user, job.organization_id, site.id, {
              ...rate.dto,
              ...(faceId ? { faceId } : {}),
            });
          }
          await m.query(
            'UPDATE import_code_claims SET site_id=$3 WHERE organization_id=$1 AND normalized_code=$2',
            [job.organization_id, item.normalized_code, site.id],
          );
          await m.query(
            "UPDATE import_items SET status='created',site_id=$2,error=NULL WHERE id=$1",
            [item.id, site.id],
          );
        } else {
          const media: MediaRow[] = await m.query(
            `SELECT a.*,i.site_id FROM import_media a JOIN import_items i ON i.id=a.item_id
            WHERE i.job_id=$1 AND i.status='created' AND (a.status='staged' OR (a.status='missing' AND a.storage_ref IS NOT NULL)) ORDER BY a.row_number FOR UPDATE OF a SKIP LOCKED LIMIT 1`,
            [job.id],
          );
          if (media[0]) {
            const asset = media[0];
            selected.media = asset;
            const bytes = await this.durableStorage.read(asset.storage_ref!);
            if (bytes.length !== asset.byte_size || sha(bytes) !== asset.content_sha256)
              throw new BadRequestException(
                'The staged file is missing or changed. Upload its original bytes again.',
              );
            const mediaService = new InventoryMediaService(scoped, this.durableStorage, inventory);
            const saved = await mediaService.upload(
              user,
              job.organization_id,
              asset.site_id!,
              { buffer: bytes, mimetype: asset.content_type!, originalname: asset.file_name },
              {
                kind: asset.kind,
                captureMethod: 'uploaded',
                ...asset.metadata,
                clientRequestId: asset.id,
              },
              asset.kind === 'board_video',
              { storageRef: asset.storage_ref!, preserveOnError: true },
            );
            await m.query(
              "UPDATE import_media SET status='attached',asset_id=$2,error=NULL WHERE id=$1",
              [asset.id, saved.id],
            );
          } else {
            const failed = await m.query(
              "SELECT 1 FROM import_items WHERE job_id=$1 AND status='failed' UNION ALL SELECT 1 FROM import_media a JOIN import_items i ON i.id=a.item_id WHERE i.job_id=$1 AND a.status='failed' LIMIT 1",
              [job.id],
            );
            await m.query('UPDATE import_jobs SET status=$2 WHERE id=$1', [
              job.id,
              failed.length ? 'blocked' : 'completed',
            ]);
          }
        }
        await m.query('UPDATE import_jobs SET updated_at=CURRENT_TIMESTAMP WHERE id=$1', [job.id]);
      });
    } catch (error) {
      if (selected) {
        const captured = selected;
        // Re-read and lock the journal after any exception. Successful commit with
        // lost response is not converted into a failure or retried child creation.
        await this.db
          .transaction(async (m) => {
            const rows: JobRow[] = await m.query(
              'SELECT * FROM import_jobs WHERE id=$1 FOR UPDATE',
              [captured.job.id],
            );
            if (!rows[0] || rows[0].status !== 'queued') return;
            if (captured.item) {
              const items: ItemRow[] = await m.query(
                'SELECT * FROM import_items WHERE id=$1 FOR UPDATE',
                [captured.item.id],
              );
              if (items[0]?.status === 'created') return;
              await m.query(
                "UPDATE import_items SET status='failed',error=$2 WHERE id=$1 AND status='pending'",
                [captured.item.id, this.safeFailure(error)],
              );
            }
            if (captured.media) {
              const media: MediaRow[] = await m.query(
                'SELECT * FROM import_media WHERE id=$1 FOR UPDATE',
                [captured.media.id],
              );
              if (media[0]?.status === 'attached') return;
              await m.query(
                "UPDATE import_media SET status='failed',error=$2 WHERE id=$1 AND status IN('staged','missing')",
                [captured.media.id, this.safeFailure(error)],
              );
            }
            await m.query(
              "UPDATE import_jobs SET status='blocked',updated_at=CURRENT_TIMESTAMP WHERE id=$1",
              [captured.job.id],
            );
          })
          .catch(() => undefined); // DB outage leaves queued durable work for restart.
      }
    } finally {
      this.active = false;
    }
  }
  private async audit(
    m: EntityManager,
    user: AuthenticatedUser,
    orgId: string,
    id: string,
    action: string,
    after: Record<string, unknown>,
  ) {
    const repo = m.getRepository(AuditLogEntity);
    await repo.save(
      repo.create({
        actorUserId: user.userId,
        actorOrgId: orgId,
        action,
        entityType: 'inventory_import',
        entityId: id,
        after,
      }),
    );
  }
  private safeFailure(error: unknown): string {
    if (error instanceof ForbiddenException)
      return 'Import paused because the initiating user no longer has active access. An authorized inventory user must sign in and resume.';
    if (error instanceof ConflictException)
      return 'Site code conflicts with existing inventory or another import. No records from this site were committed.';
    if (error instanceof BadRequestException)
      // eslint-disable-next-line no-control-regex -- bound display of trusted domain validation messages
      return error.message.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 500);
    return 'Processing was interrupted. Completed drafts are preserved. Resume to retry unfinished work; contact an administrator if it repeats.';
  }
}
