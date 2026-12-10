export type BookingWorkflowStatus =
  | 'requested'
  | 'held'
  | 'confirmed'
  | 'live'
  | 'completed'
  | 'cancelled';

export interface BrandClientOption {
  id: string;
  name: string;
  country: string | null;
  defaultCurrency: string;
}

export interface CreateCampaignFromPlanItemInput {
  faceId: string;
  startDate?: string;
  endDate?: string;
  spotsPerLoop?: number;
}

export interface CreateCampaignFromPlanInput {
  name: string;
  clientOrgId?: string | null;
  objective?: string | null;
  targetAudience?: string | null;
  currency: string;
  flightStart: string;
  flightEnd: string;
  totalBudget?: number | null;
  holdRequestedHours?: 48 | 72 | 120 | 168;
  items: CreateCampaignFromPlanItemInput[];
}

export interface BookingLineItem {
  id: string;
  campaignItemId: string;
  campaignId: string;
  campaignName: string;
  agencyOrgId: string;
  agencyOrgName: string;
  clientOrgId: string | null;
  clientName: string | null;
  faceId: string;
  faceLabel: string;
  siteId: string;
  siteCode: string;
  siteName: string;
  city: string;
  country: string;
  format: string;
  dimensions: string;
  partnerOrgId: string;
  partnerOrgName: string;
  startDate: string;
  endDate: string;
  days: number;
  status: BookingWorkflowStatus;
  holdExpiresAt: string | null;
  rate: number | null;
  currency: string;
  fxRateRef: number | null;
  cancelledReason: string | null;
  conflictCount: number;
  blackoutCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface BookingQuoteLineItem {
  faceId: string;
  faceLabel: string;
  siteCode: string;
  siteName: string;
  startDate: string;
  endDate: string;
  days: number;
  nativeAmount: number;
  nativeCurrency: string;
  amount: number;
  currency: string;
  fxRate: number;
  fxSource: string;
  fxAsOf: string;
  holdRequestedHours?: number;
  partnerCounterRate?: number;
  partnerNotes?: string;
}

export interface BookingQuoteSummary {
  id: string;
  campaignId: string | null;
  bookingId: string | null;
  currency: string;
  subtotal: number;
  taxes: number;
  total: number;
  rackSubtotal?: number | null;
  rackTaxes?: number | null;
  rackTotal?: number | null;
  negotiatedSavings?: number | null;
  discountPct?: number | null;
  rateTier?: 'rack' | 'agency_negotiated';
  invoiceNumber?: string | null;
  invoicedAt?: string | null;
  paidAt?: string | null;
  paymentReference?: string | null;
  fxRateRef: number | null;
  status: 'draft' | 'issued' | 'invoiced' | 'paid' | 'void';
  lineItems: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreativeSummary {
  id: string;
  campaignId: string;
  campaignName?: string | null;
  faceId: string | null;
  faceLabel: string | null;
  siteName: string | null;
  name: string;
  fileRef: string | null;
  storageRef?: string | null;
  mimeType?: string | null;
  fileSizeBytes?: number | null;
  dimensions: string | null;
  status: 'draft' | 'uploaded' | 'approved' | 'rejected';
  reviewNotes?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BookingAmendmentSummary {
  id: string;
  bookingId: string;
  campaignId: string | null;
  amendmentType: 'date_extension' | 'site_swap';
  status: 'applied' | 'pending' | 'rejected';
  reason: string;
  previousFaceId: string;
  newFaceId: string;
  previousFaceLabel?: string | null;
  newFaceLabel?: string | null;
  previousStartDate: string;
  newStartDate: string;
  previousEndDate: string;
  newEndDate: string;
  previousTotal: number | null;
  newTotal: number | null;
  currency: string | null;
  createdAt: string;
}

export interface AgencyCampaignBookingDetail {
  id: string;
  name: string;
  clientOrgId: string | null;
  clientName: string | null;
  objective: string | null;
  targetAudience: string | null;
  currency: string;
  totalBudget: number | null;
  flightStart: string | null;
  flightEnd: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  bookings: BookingLineItem[];
  quotes: BookingQuoteSummary[];
  creatives: CreativeSummary[];
  amendments?: BookingAmendmentSummary[];
}

export interface AgencyCampaignsBookingListResponse {
  items: AgencyCampaignBookingDetail[];
  summary: {
    activeCampaigns: number;
    pendingRequests: number;
    activeHolds: number;
    confirmedFaces: number;
    committedSpendByCurrency: Record<string, number>;
    nextHoldExpiry: string | null;
  };
  asOf: string;
}

export interface FaceCalendarBlock {
  id: string;
  kind: 'booking' | 'blackout';
  status: string;
  startDate: string;
  endDate: string;
  label: string;
  campaignName?: string | null;
  agencyOrgName?: string | null;
}

export interface PartnerFaceCalendarRow {
  faceId: string;
  faceLabel: string;
  siteId: string;
  siteCode: string;
  siteName: string;
  city: string;
  blocks: FaceCalendarBlock[];
}

export interface PartnerBookingsInboxResponse {
  items: BookingLineItem[];
  counts: {
    requested: number;
    held: number;
    confirmed: number;
    live: number;
    cancelled: number;
    total: number;
  };
  pipelineByCurrency: Record<string, number>;
  calendar: PartnerFaceCalendarRow[];
  creatives?: CreativeSummary[];
  asOf: string;
}
