import { apiFetch, apiJson } from './api';
import type {
  CampaignPlanStatusResponse,
  ClientApprovalRecord,
  OrgPlanSummaryListResponse,
  PartnerHoldExtensionItem,
  PlanVersionAudienceSnapshot,
  PlanVersionDraftContext,
  PlanVersionSummaryRecord,
} from '@abonten/contracts/plan-versions';
import type { PlanCommercialConfig } from '@abonten/contracts/planning-draft';

const headers = (orgId?: string): Record<string, string> => ({
  'Content-Type': 'application/json',
  ...(orgId ? { 'X-Org-Id': orgId } : {}),
});

export function listOrgPlansSummary(
  orgId: string,
  signal?: AbortSignal,
): Promise<OrgPlanSummaryListResponse> {
  return apiJson('/api/planning/v1/plans/org-summary', {
    headers: headers(orgId),
    signal,
  });
}

export function getCampaignPlanStatus(
  orgId: string,
  campaignId: string,
  signal?: AbortSignal,
): Promise<CampaignPlanStatusResponse> {
  return apiJson(`/api/planning/v1/plans/campaign/${encodeURIComponent(campaignId)}/status`, {
    headers: headers(orgId),
    signal,
  });
}

export function extendCampaignHolds(
  orgId: string,
  campaignId: string,
  holdHours: 48 | 72 | 120 | 168,
): Promise<CampaignPlanStatusResponse> {
  return apiJson(`/api/planning/v1/plans/campaign/${encodeURIComponent(campaignId)}/extend-holds`, {
    method: 'POST',
    headers: headers(orgId),
    body: JSON.stringify({ holdHours }),
  });
}

export function listPartnerHoldExtensions(
  orgId?: string,
  signal?: AbortSignal,
): Promise<{ items: PartnerHoldExtensionItem[] }> {
  return apiJson('/api/planning/v1/plans/partner/hold-extensions', {
    headers: headers(orgId),
    signal,
  });
}

export function respondToPartnerHoldExtension(
  bookingId: string,
  payload: { decision: 'accept' | 'decline'; holdHours?: 48 | 72 | 120 | 168; reason?: string },
  orgId?: string,
): Promise<{ bookingId: string; decision: 'accept' | 'decline'; holdExpiresAt: string | null }> {
  return apiJson(`/api/planning/v1/plans/bookings/${encodeURIComponent(bookingId)}/hold-extension`, {
    method: 'POST',
    headers: headers(orgId),
    body: JSON.stringify(payload),
  });
}

export function lockPlanVersion(
  orgId: string,
  campaignId: string,
  payload: {
    sourceDraftId?: string | null;
    countryCode?: string | null;
    commercial: PlanCommercialConfig;
    audience?: PlanVersionAudienceSnapshot | null;
    draftContext?: PlanVersionDraftContext | null;
    fxRef?: string | null;
  },
): Promise<PlanVersionSummaryRecord> {
  return apiJson(`/api/planning/v1/plans/campaign/${encodeURIComponent(campaignId)}/versions`, {
    method: 'POST',
    headers: headers(orgId),
    body: JSON.stringify(payload),
  });
}

export function sendPlanVersionToClient(
  orgId: string,
  versionId: string,
): Promise<PlanVersionSummaryRecord> {
  return apiJson(`/api/planning/v1/plans/versions/${encodeURIComponent(versionId)}/send`, {
    method: 'POST',
    headers: headers(orgId),
  });
}

export function confirmApprovedPlanVersion(
  orgId: string,
  versionId: string,
): Promise<PlanVersionSummaryRecord> {
  return apiJson(`/api/planning/v1/plans/versions/${encodeURIComponent(versionId)}/confirm`, {
    method: 'POST',
    headers: headers(orgId),
  });
}

export function listClientApprovals(
  orgId?: string,
  signal?: AbortSignal,
): Promise<{ items: ClientApprovalRecord[] }> {
  return apiJson('/api/planning/v1/client-approvals', {
    headers: headers(orgId),
    signal,
  });
}

export function approveClientPlanVersion(
  versionId: string,
  note?: string,
  orgId?: string,
): Promise<ClientApprovalRecord> {
  return apiJson(`/api/planning/v1/client-approvals/${encodeURIComponent(versionId)}/approve`, {
    method: 'POST',
    headers: headers(orgId),
    body: JSON.stringify({ ...(note ? { note } : {}) }),
  });
}

export async function downloadPlanScheduleXlsx(
  versionId: string,
  view: 'client' | 'agency',
  orgId?: string,
  fallbackFilename?: string,
): Promise<void> {
  const res = await apiFetch(
    `/api/planning/v1/plans/versions/${encodeURIComponent(versionId)}/schedule.xlsx?view=${view}`,
    {
      headers: {
        ...(orgId ? { 'X-Org-Id': orgId } : {}),
      },
    },
  );
  if (!res.ok) {
    throw new Error(`Could not download ${view} media schedule (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] ?? fallbackFilename ?? `media-schedule-${view}.xlsx`;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export async function downloadPlanPitchDeckPptx(
  versionId: string,
  orgId?: string,
  fallbackFilename?: string,
): Promise<void> {
  const res = await apiFetch(
    `/api/planning/v1/plans/versions/${encodeURIComponent(versionId)}/pitch-deck.pptx`,
    {
      headers: {
        ...(orgId ? { 'X-Org-Id': orgId } : {}),
      },
    },
  );
  if (!res.ok) {
    throw new Error(`Could not download pitch pack (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] ?? fallbackFilename ?? 'client-pitch-pack.pptx';
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export async function downloadPitchDeckPdf(
  versionId: string,
  orgId?: string,
  fallbackFilename?: string,
): Promise<void> {
  const res = await apiFetch(
    `/api/planning/v1/plans/versions/${encodeURIComponent(versionId)}/pitch-deck.pdf`,
    {
      headers: {
        ...(orgId ? { 'X-Org-Id': orgId } : {}),
      },
    },
  );
  if (!res.ok) {
    throw new Error(`Could not download PDF pitch pack (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] ?? fallbackFilename ?? 'client-pitch-pack.pdf';
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export async function downloadPlanCostReachChartSvg(
  versionId: string,
  orgId?: string,
  fallbackFilename?: string,
): Promise<void> {
  const res = await apiFetch(
    `/api/planning/v1/plans/versions/${encodeURIComponent(versionId)}/cost-reach-chart.svg`,
    {
      headers: {
        ...(orgId ? { 'X-Org-Id': orgId } : {}),
      },
    },
  );
  if (!res.ok) {
    throw new Error(`Could not download Cost vs. Reach chart (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] ?? fallbackFilename ?? 'cost-vs-reach-chart.svg';
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export interface WorkingDraftExportPayload {
  campaignName?: string | null;
  clientName?: string | null;
  clientOrgId?: string | null;
  strategySummary?: string | null;
  targetDescription?: string | null;
  studyId?: string | null;
  countryCode?: string | null;
  currency?: string | null;
  flightStart?: string | null;
  flightEnd?: string | null;
  budget?: number | null;
  commercial?: PlanCommercialConfig | null;
  faces: Array<{
    siteId: string;
    faceId: string;
    startDate?: string | null;
    endDate?: string | null;
  }>;
}

async function triggerPostBlobDownload(
  path: string,
  payload: WorkingDraftExportPayload,
  fallbackFilename: string,
  orgId?: string,
): Promise<void> {
  const res = await apiFetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(orgId ? { 'X-Org-Id': orgId } : {}),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      errText
        ? `Export failed (HTTP ${res.status}): ${errText.slice(0, 160)}`
        : `Could not generate export (HTTP ${res.status}).`,
    );
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] ?? fallbackFilename;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function downloadDraftScheduleXlsx(
  payload: WorkingDraftExportPayload,
  view: 'client' | 'agency',
  orgId?: string,
): Promise<void> {
  return triggerPostBlobDownload(
    `/api/planning/v1/plans/draft-export/schedule.xlsx?view=${view}`,
    payload,
    `buying-intention-${view}-schedule.xlsx`,
    orgId,
  );
}

export function downloadDraftPitchDeckPptx(
  payload: WorkingDraftExportPayload,
  orgId?: string,
): Promise<void> {
  return triggerPostBlobDownload(
    '/api/planning/v1/plans/draft-export/pitch-deck.pptx',
    payload,
    'buying-intention-strategy-pack.pptx',
    orgId,
  );
}

export function downloadDraftPitchDeckPdf(
  payload: WorkingDraftExportPayload,
  orgId?: string,
): Promise<void> {
  return triggerPostBlobDownload(
    '/api/planning/v1/plans/draft-export/pitch-deck.pdf',
    payload,
    'buying-intention-strategy-pack.pdf',
    orgId,
  );
}

export function downloadDraftCostReachChartSvg(
  payload: WorkingDraftExportPayload,
  orgId?: string,
): Promise<void> {
  return triggerPostBlobDownload(
    '/api/planning/v1/plans/draft-export/cost-reach-chart.svg',
    payload,
    'buying-intention-cost-vs-reach.svg',
    orgId,
  );
}
