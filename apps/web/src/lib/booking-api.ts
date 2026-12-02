import type {
  AgencyCampaignBookingDetail,
  AgencyCampaignsBookingListResponse,
  BookingLineItem,
  BrandClientOption,
  CreateCampaignFromPlanInput,
  CreativeSummary,
  FaceCalendarBlock,
  PartnerBookingsInboxResponse,
} from '@abonten/contracts/booking-workflow';
import { apiJson } from './api';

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
