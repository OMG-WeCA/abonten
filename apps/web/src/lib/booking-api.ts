import type {
  AgencyCampaignBookingDetail,
  AgencyCampaignsBookingListResponse,
  BookingAmendmentSummary,
  BookingLineItem,
  BrandClientOption,
  CreateCampaignFromPlanInput,
  CreativeSummary,
  FaceCalendarBlock,
  PartnerBookingsInboxResponse,
} from '@abonten/contracts/booking-workflow';
import { apiFetch, apiJson } from './api';

const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

export function listBrandClients(): Promise<BrandClientOption[]> {
  return apiJson<BrandClientOption[]>('/api/booking/clients');
}

export function createCampaignFromPlan(
  input: CreateCampaignFromPlanInput,
): Promise<AgencyCampaignBookingDetail> {
  return apiJson<AgencyCampaignBookingDetail>('/api/booking/campaigns/from-plan', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

export function listAgencyCampaigns(): Promise<AgencyCampaignsBookingListResponse> {
  return apiJson<AgencyCampaignsBookingListResponse>('/api/booking/campaigns');
}

export function getAgencyCampaign(campaignId: string): Promise<AgencyCampaignBookingDetail> {
  return apiJson<AgencyCampaignBookingDetail>(
    `/api/booking/campaigns/${encodeURIComponent(campaignId)}`,
  );
}

export function listPartnerBookingRequests(
  status?: string,
): Promise<PartnerBookingsInboxResponse> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiJson<PartnerBookingsInboxResponse>(`/api/booking/partner/requests${qs}`);
}

export function grantBookingHold(
  bookingId: string,
  input: { holdHours?: number; counterRate?: number; notes?: string },
): Promise<BookingLineItem> {
  return apiJson<BookingLineItem>(`/api/booking/${encodeURIComponent(bookingId)}/hold`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

export function confirmBooking(
  bookingId: string,
  input: { agreedRate?: number; notes?: string } = {},
): Promise<BookingLineItem> {
  return apiJson<BookingLineItem>(`/api/booking/${encodeURIComponent(bookingId)}/confirm`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

export function cancelBooking(bookingId: string, reason: string): Promise<BookingLineItem> {
  return apiJson<BookingLineItem>(`/api/booking/${encodeURIComponent(bookingId)}/cancel`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ reason }),
  });
}

export function addCampaignCreative(
  campaignId: string,
  input: {
    name: string;
    faceId?: string | null;
    fileRef?: string | null;
    dimensions?: string | null;
    status?: 'draft' | 'uploaded' | 'approved';
  },
): Promise<CreativeSummary> {
  return apiJson<CreativeSummary>(
    `/api/booking/campaigns/${encodeURIComponent(campaignId)}/creatives`,
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(input),
    },
  );
}

export function deleteCampaignCreative(creativeId: string): Promise<{ deleted: true }> {
  return apiJson<{ deleted: true }>(`/api/booking/creatives/${encodeURIComponent(creativeId)}`, {
    method: 'DELETE',
  });
}

export function getFaceCalendar(faceId: string): Promise<FaceCalendarBlock[]> {
  return apiJson<FaceCalendarBlock[]>(`/api/booking/faces/${encodeURIComponent(faceId)}/calendar`);
}

export function amendBooking(
  bookingId: string,
  input: {
    amendmentType: 'date_extension' | 'site_swap';
    reason: string;
    newFaceId?: string;
    newStartDate?: string;
    newEndDate?: string;
  },
): Promise<{ booking: BookingLineItem; amendment: BookingAmendmentSummary }> {
  return apiJson<{ booking: BookingLineItem; amendment: BookingAmendmentSummary }>(
    `/api/booking/${encodeURIComponent(bookingId)}/amend`,
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(input),
    },
  );
}

export async function downloadCampaignQuotePdf(
  campaignId: string,
  fallbackName = 'abonten-quote.pdf',
): Promise<void> {
  const res = await apiFetch(`/api/booking/campaigns/${encodeURIComponent(campaignId)}/quote.pdf`, {
    headers: { Accept: 'application/pdf' },
  });
  if (!res.ok) {
    throw new Error(`Could not download quote PDF (${res.status}).`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fallbackName;
  a.click();
  URL.revokeObjectURL(url);
}

export function uploadCampaignCreative(
  campaignId: string,
  input: {
    file: File;
    name?: string;
    faceId?: string | null;
    dimensions?: string | null;
  },
): Promise<CreativeSummary> {
  const form = new FormData();
  form.append('file', input.file);
  if (input.name?.trim()) form.append('name', input.name.trim());
  if (input.faceId) form.append('faceId', input.faceId);
  if (input.dimensions?.trim()) form.append('dimensions', input.dimensions.trim());
  return apiJson<CreativeSummary>(
    `/api/booking/campaigns/${encodeURIComponent(campaignId)}/creatives/upload`,
    {
      method: 'POST',
      body: form,
    },
  );
}

export async function openCreativeFile(creativeId: string): Promise<void> {
  const res = await apiFetch(`/api/booking/creatives/${encodeURIComponent(creativeId)}/file`);
  if (!res.ok) {
    throw new Error(`Could not open artwork file (${res.status}).`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener,noreferrer');
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function reviewCampaignCreative(
  creativeId: string,
  input: { decision: 'approved' | 'rejected'; notes?: string },
): Promise<CreativeSummary> {
  return apiJson<CreativeSummary>(
    `/api/booking/creatives/${encodeURIComponent(creativeId)}/review`,
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(input),
    },
  );
}

export function issueCampaignInvoice(campaignId: string): Promise<{
  invoiceNumber: string;
  invoicedCount: number;
  total: number;
  currency: string;
}> {
  return apiJson(`/api/booking/campaigns/${encodeURIComponent(campaignId)}/invoice`, {
    method: 'POST',
    headers: JSON_HEADERS,
  });
}

export function markQuotePaid(
  quoteId: string,
  paymentReference?: string,
): Promise<{ id: string; status: string; invoiceNumber?: string | null }> {
  return apiJson(`/api/booking/quotes/${encodeURIComponent(quoteId)}/mark-paid`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ ...(paymentReference ? { paymentReference } : {}) }),
  });
}

export async function downloadCampaignInvoicePdf(
  campaignId: string,
  fallbackName = 'abonten-invoice.pdf',
): Promise<void> {
  const res = await apiFetch(
    `/api/booking/campaigns/${encodeURIComponent(campaignId)}/invoice.pdf`,
    { headers: { Accept: 'application/pdf' } },
  );
  if (!res.ok) {
    throw new Error(`Could not download invoice PDF (${res.status}).`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fallbackName;
  a.click();
  URL.revokeObjectURL(url);
}
