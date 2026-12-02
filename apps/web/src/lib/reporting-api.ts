import type {
  CampaignDeliveryReport,
  CreateReportExportInput,
  CreateReportScheduleInput,
  MarketplaceAnalyticsReport,
  PartnerUtilizationReport,
  ReportRunSummary,
  ReportScheduleSummary,
} from '@abonten/contracts/reporting';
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

export async function getCampaignDeliveryReport(
  campaignId?: string,
): Promise<CampaignDeliveryReport> {
  const qs = campaignId ? `?campaignId=${encodeURIComponent(campaignId)}` : '';
  const res = await apiFetch(`/api/reporting/campaign-delivery${qs}`, { method: 'GET' });
  return readJson<CampaignDeliveryReport>(res);
}

export async function getPartnerUtilizationReport(): Promise<PartnerUtilizationReport> {
  const res = await apiFetch('/api/reporting/partner-utilization', { method: 'GET' });
  return readJson<PartnerUtilizationReport>(res);
}

export async function getMarketplaceAnalyticsReport(): Promise<MarketplaceAnalyticsReport> {
  const res = await apiFetch('/api/reporting/marketplace-analytics', { method: 'GET' });
  return readJson<MarketplaceAnalyticsReport>(res);
}

export async function listReportRuns(): Promise<ReportRunSummary[]> {
  const res = await apiFetch('/api/reporting/runs', { method: 'GET' });
  return readJson<ReportRunSummary[]>(res);
}

export async function createReportExport(
  input: CreateReportExportInput,
): Promise<ReportRunSummary> {
  const res = await apiFetch('/api/reporting/exports', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  return readJson<ReportRunSummary>(res);
}

export async function downloadReportRun(
  runId: string,
  fallbackFileName: string,
): Promise<{ fileName: string; byteSize: number; contentType: string }> {
  const res = await apiFetch(`/api/reporting/runs/${encodeURIComponent(runId)}/download`, {
    method: 'GET',
  });
  if (!res.ok) {
    throw new Error(`Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const contentType = res.headers.get('content-type') ?? blob.type ?? 'application/octet-stream';
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const fileName = match?.[1] ?? fallbackFileName;

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return { fileName, byteSize: blob.size, contentType };
}

export async function listReportSchedules(): Promise<ReportScheduleSummary[]> {
  const res = await apiFetch('/api/reporting/schedules', { method: 'GET' });
  return readJson<ReportScheduleSummary[]>(res);
}

export async function createReportSchedule(
  input: CreateReportScheduleInput,
): Promise<ReportScheduleSummary> {
  const res = await apiFetch('/api/reporting/schedules', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  return readJson<ReportScheduleSummary>(res);
}

export async function deleteReportSchedule(id: string): Promise<{ deleted: true; id: string }> {
  const res = await apiFetch(`/api/reporting/schedules/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  return readJson<{ deleted: true; id: string }>(res);
}
