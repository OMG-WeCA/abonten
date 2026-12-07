import type {
  AdminBillboardDetail,
  AdminBillboardListResponse,
  BulkModerateBillboardsInput,
  ModerateBillboardStatusInput,
  PlatformAiUsageSummaryResponse,
  PlatformAuditLogListResponse,
  PlatformMarketsAndFxResponse,
  PlatformNegotiatedRateItem,
  PlatformNegotiatedRatesResponse,
  PlatformOrganizationItem,
  PlatformOverviewResponse,
  UpdateAdminBillboardInput,
  UpdateOrganizationAiVoiceInput,
} from '@abonten/contracts/platform-admin';
import { apiFetch } from './api';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { message?: string | string[] };
      if (Array.isArray(body.message)) message = body.message.join(', ');
      else if (typeof body.message === 'string') message = body.message;
    } catch {
      // ignore non-json error body
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export async function getPlatformOverview(): Promise<PlatformOverviewResponse> {
  const res = await apiFetch('/api/platform-admin/overview', { method: 'GET' });
  return readJson<PlatformOverviewResponse>(res);
}

export async function listAdminBillboards(params: {
  search?: string;
  status?: string;
  city?: string;
  country?: string;
  format?: string;
  organizationId?: string;
  page?: number;
  limit?: number;
}): Promise<AdminBillboardListResponse> {
  const qs = new URLSearchParams();
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.status && params.status !== 'all') qs.set('status', params.status);
  if (params.city && params.city !== 'all') qs.set('city', params.city);
  if (params.country && params.country !== 'all') qs.set('country', params.country);
  if (params.format && params.format !== 'all') qs.set('format', params.format);
  if (params.organizationId && params.organizationId !== 'all') {
    qs.set('organizationId', params.organizationId);
  }
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await apiFetch(`/api/platform-admin/billboards${suffix}`, { method: 'GET' });
  return readJson<AdminBillboardListResponse>(res);
}

export async function getAdminBillboardDetail(siteId: string): Promise<AdminBillboardDetail> {
  const res = await apiFetch(`/api/platform-admin/billboards/${encodeURIComponent(siteId)}`, {
    method: 'GET',
  });
  return readJson<AdminBillboardDetail>(res);
}

export async function updateAdminBillboard(
  siteId: string,
  input: UpdateAdminBillboardInput,
): Promise<AdminBillboardDetail> {
  const res = await apiFetch(`/api/platform-admin/billboards/${encodeURIComponent(siteId)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  return readJson<AdminBillboardDetail>(res);
}

export async function moderateAdminBillboardStatus(
  siteId: string,
  input: ModerateBillboardStatusInput,
): Promise<AdminBillboardDetail> {
  const res = await apiFetch(
    `/api/platform-admin/billboards/${encodeURIComponent(siteId)}/status`,
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(input),
    },
  );
  return readJson<AdminBillboardDetail>(res);
}

export async function bulkModerateAdminBillboards(
  input: BulkModerateBillboardsInput,
): Promise<{ updatedCount: number; siteIds: string[]; targetStatus: string }> {
  const res = await apiFetch('/api/platform-admin/billboards/bulk-status', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  return readJson<{ updatedCount: number; siteIds: string[]; targetStatus: string }>(res);
}

export async function downloadAdminCsv(pathWithQuery: string, fallbackFileName: string): Promise<void> {
  const res = await apiFetch(pathWithQuery, { method: 'GET' });
  if (!res.ok) throw new Error(`Export failed (${res.status})`);
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const fileName = match?.[1] ?? fallbackFileName;
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function listPlatformOrganizations(): Promise<PlatformOrganizationItem[]> {
  const res = await apiFetch('/api/platform-admin/organizations', { method: 'GET' });
  return readJson<PlatformOrganizationItem[]>(res);
}

export async function updatePlatformOrganizationStatus(
  orgId: string,
  status: 'active' | 'suspended',
  reason?: string,
): Promise<{ id: string; status: string }> {
  const res = await apiFetch(
    `/api/platform-admin/organizations/${encodeURIComponent(orgId)}/status`,
    {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify({ status, reason }),
    },
  );
  return readJson<{ id: string; status: string }>(res);
}

export async function listPlatformAuditLogs(params: {
  action?: string;
  entityType?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<PlatformAuditLogListResponse> {
  const qs = new URLSearchParams();
  if (params.action && params.action !== 'all') qs.set('action', params.action);
  if (params.entityType && params.entityType !== 'all') qs.set('entityType', params.entityType);
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await apiFetch(`/api/platform-admin/audit-logs${suffix}`, { method: 'GET' });
  return readJson<PlatformAuditLogListResponse>(res);
}

export async function getPlatformMarketsAndFx(): Promise<PlatformMarketsAndFxResponse> {
  const res = await apiFetch('/api/platform-admin/markets', { method: 'GET' });
  return readJson<PlatformMarketsAndFxResponse>(res);
}

export async function createPlatformMarket(input: {
  name: string;
  country: string;
}): Promise<{ id: string; name: string; country: string; createdAt: string }> {
  const res = await apiFetch('/api/platform-admin/markets', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  return readJson<{ id: string; name: string; country: string; createdAt: string }>(res);
}

export async function updatePlatformOrganizationAiVoice(
  orgId: string,
  input: UpdateOrganizationAiVoiceInput,
): Promise<{ id: string; liveVoiceEnabled: boolean; liveVoiceMaxSessionMinutes: number }> {
  const res = await apiFetch(
    `/api/platform-admin/organizations/${encodeURIComponent(orgId)}/ai-voice`,
    {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify(input),
    },
  );
  return readJson<{ id: string; liveVoiceEnabled: boolean; liveVoiceMaxSessionMinutes: number }>(res);
}

export async function getPlatformAiUsage(days = 30): Promise<PlatformAiUsageSummaryResponse> {
  const res = await apiFetch(`/api/platform-admin/ai-usage?days=${encodeURIComponent(String(days))}`, {
    method: 'GET',
  });
  return readJson<PlatformAiUsageSummaryResponse>(res);
}

export async function listPlatformNegotiatedRates(): Promise<PlatformNegotiatedRatesResponse> {
  const res = await apiFetch('/api/platform-admin/negotiated-rates', { method: 'GET' });
  return readJson<PlatformNegotiatedRatesResponse>(res);
}

export async function proposePlatformNegotiatedRate(input: {
  siteId: string;
  faceId?: string;
  targetOrgIds: string[];
  discountPct?: number;
  rates?: { perDay?: number; perWeek?: number; perMonth?: number };
  currency?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
  notes?: string;
}): Promise<PlatformNegotiatedRateItem> {
  const res = await apiFetch('/api/platform-admin/negotiated-rates', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  return readJson<PlatformNegotiatedRateItem>(res);
}

export async function revokePlatformNegotiatedRate(
  rateCardId: string,
  reason?: string,
): Promise<{ id: string; negotiationStatus: 'revoked' }> {
  const res = await apiFetch(
    `/api/platform-admin/negotiated-rates/${encodeURIComponent(rateCardId)}/revoke`,
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ reason }),
    },
  );
  return readJson<{ id: string; negotiationStatus: 'revoked' }>(res);
}
