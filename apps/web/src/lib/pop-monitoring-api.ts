import type {
  CreatePopCheckInput,
  IssueCommentSummary,
  IssueLifecycleStatus,
  IssueSeverity,
  IssueType,
  MonitoringIssueSummary,
  MonitoringOverviewResponse,
  PartnerPopWorkspaceResponse,
  PopPhotoKind,
  PopPhotoSummary,
  PopRecordSummary,
} from '@abonten/contracts/pop-monitoring';
import { apiFetch, apiJson } from './api';

const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

export function getPartnerPopWorkspace(date?: string): Promise<PartnerPopWorkspaceResponse> {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  return apiJson<PartnerPopWorkspaceResponse>(`/api/pop/workspace${qs}`);
}

export function createPopCheck(input: CreatePopCheckInput): Promise<PopRecordSummary> {
  return apiJson<PopRecordSummary>('/api/pop/checks', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

export async function uploadPopPhoto(
  popId: string,
  file: File,
  kind: PopPhotoKind = 'creative_visible',
): Promise<PopPhotoSummary> {
  const formData = new FormData();
  formData.append('file', file);
  return apiJson<PopPhotoSummary>(
    `/api/pop/checks/${encodeURIComponent(popId)}/photos?kind=${encodeURIComponent(kind)}`,
    {
      method: 'POST',
      body: formData,
      timeoutMs: 30000,
    },
  );
}

/** Fetch a private POP photo using the active Bearer session and return an object URL. */
export async function fetchPopPhotoObjectUrl(fileUrl: string): Promise<string | null> {
  const response = await apiFetch(fileUrl, {
    headers: { Accept: 'image/jpeg,image/*' },
    timeoutMs: 20000,
  });
  if (!response.ok) return null;
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

export function getMonitoringOverview(campaignId?: string): Promise<MonitoringOverviewResponse> {
  const qs = campaignId ? `?campaignId=${encodeURIComponent(campaignId)}` : '';
  return apiJson<MonitoringOverviewResponse>(`/api/monitoring/overview${qs}`);
}

export function createMonitoringIssue(input: {
  campaignId: string;
  bookingId?: string | null;
  popId?: string | null;
  type: IssueType;
  severity?: IssueSeverity;
  summary: string;
}): Promise<MonitoringIssueSummary> {
  return apiJson<MonitoringIssueSummary>('/api/monitoring/issues', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

export function updateMonitoringIssueStatus(
  issueId: string,
  status: IssueLifecycleStatus,
  note?: string,
): Promise<MonitoringIssueSummary> {
  return apiJson<MonitoringIssueSummary>(
    `/api/monitoring/issues/${encodeURIComponent(issueId)}/status`,
    {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify({ status, ...(note ? { note } : {}) }),
    },
  );
}

export function addMonitoringIssueComment(
  issueId: string,
  body: string,
): Promise<IssueCommentSummary> {
  return apiJson<IssueCommentSummary>(
    `/api/monitoring/issues/${encodeURIComponent(issueId)}/comments`,
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ body }),
    },
  );
}
