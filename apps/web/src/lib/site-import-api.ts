import { ApiError, apiFetch, apiJson, requestLocale } from './api';

export interface SiteImportIssue {
  sheet: string;
  row: number;
  field: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface SiteImportMedia {
  row: number;
  fileName: string;
  kind: string;
  status: 'missing' | 'staged' | 'attached' | 'failed';
  error?: string | null;
}

export interface SiteImportItem {
  id: string;
  code: string;
  name: string;
  row: number;
  status: 'pending' | 'created' | 'failed';
  siteId?: string | null;
  error?: string | null;
  faces: number;
  rates: number;
  media: SiteImportMedia[];
}

export interface SiteImportJob {
  id: string;
  status: 'preview' | 'queued' | 'paused' | 'blocked' | 'completed' | 'archived';
  version: string;
  contentHash: string;
  fileName: string;
  createdAt: string;
  issues: SiteImportIssue[];
  items: SiteImportItem[];
  totals: { sites: number; created: number; failed: number; pending: number };
  canCommit: boolean;
}

export type SiteImportSummary = Pick<
  SiteImportJob,
  'id' | 'status' | 'fileName' | 'createdAt' | 'totals'
>;

const base = '/api/inventory/imports';
const scoped = (orgId: string) => ({ 'X-Org-Id': orgId });

export function listSiteImports(orgId: string, signal?: AbortSignal) {
  return apiJson<{ items: SiteImportSummary[] }>(base, {
    headers: scoped(orgId),
    signal,
  });
}

export function getSiteImport(orgId: string, id: string, signal?: AbortSignal) {
  return apiJson<SiteImportJob>(`${base}/${encodeURIComponent(id)}`, {
    headers: scoped(orgId),
    signal,
  });
}

export function previewSiteImport(orgId: string, file: File) {
  const body = new FormData();
  body.append('file', file);
  return apiJson<SiteImportJob>(base, {
    method: 'POST',
    headers: scoped(orgId),
    body,
    timeoutMs: 120_000,
  });
}

export function commitSiteImport(orgId: string, id: string, expectedContentHash: string) {
  return apiJson<SiteImportJob>(`${base}/${encodeURIComponent(id)}/commit`, {
    method: 'POST',
    headers: { ...scoped(orgId), 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedContentHash }),
    timeoutMs: 60_000,
  });
}

export function pauseSiteImport(orgId: string, id: string) {
  return apiJson<SiteImportJob>(`${base}/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    headers: scoped(orgId),
    timeoutMs: 60_000,
  });
}

export function archiveSiteImport(orgId: string, id: string) {
  return apiJson<SiteImportJob>(`${base}/${encodeURIComponent(id)}/discard`, {
    method: 'POST',
    headers: scoped(orgId),
    timeoutMs: 60_000,
  });
}

export function uploadSiteImportMedia(orgId: string, id: string, file: File) {
  const body = new FormData();
  body.append('file', file);
  return apiJson<SiteImportJob>(`${base}/${encodeURIComponent(id)}/attachments`, {
    method: 'POST',
    headers: scoped(orgId),
    body,
    timeoutMs: 180_000,
  });
}

/** Download responses need the same authorization and tenant context as job reads. */
export async function downloadSiteImportFile(orgId: string, id?: string): Promise<Blob> {
  const response = await apiFetch(
    id ? `${base}/${encodeURIComponent(id)}/errors` : `${base}/template`,
    { headers: scoped(orgId), timeoutMs: 60_000 },
  );
  if (!response.ok) {
    throw new ApiError(
      requestLocale() === 'fr'
        ? 'Téléchargement indisponible. Actualisez votre accès et réessayez.'
        : 'Download unavailable. Refresh your access and try again.',
      response.status,
    );
  }
  return response.blob();
}
