export type PopConditionStatus =
  | 'intact'
  | 'damaged'
  | 'creative_missing'
  | 'lighting_issue'
  | 'wrong_creative'
  | 'obstructed'
  | 'competitor_overlap'
  | 'site_down';

export type PopPhotoKind = 'creative_visible' | 'context' | 'night' | 'detail';

export type PopGeofenceStatus = 'verified' | 'warning' | 'out_of_range' | 'missing';

export type IssueType =
  | 'damaged'
  | 'creative_missing'
  | 'lighting_issue'
  | 'wrong_creative'
  | 'obstructed'
  | 'competitor_overlap'
  | 'site_down'
  | 'missed_pop'
  | 'client_flag'
  | 'other';

export type IssueSeverity = 'low' | 'medium' | 'high' | 'critical';

export type IssueLifecycleStatus =
  | 'open'
  | 'acknowledged'
  | 'in_progress'
  | 'resolved'
  | 'closed';

export interface PopPhotoSummary {
  id: string;
  popId: string;
  kind: PopPhotoKind;
  fileUrl: string;
  exif: Record<string, unknown> | null;
  createdAt: string;
}

export interface PopIntegrityMetadata {
  distanceMetres: number | null;
  geofenceStatus: PopGeofenceStatus;
  clientRecordId?: string | null;
  supersedesPopId?: string | null;
  correctionReason?: string | null;
  capturedByUserId?: string | null;
  capturedByName?: string | null;
}

export interface PopRecordSummary {
  id: string;
  bookingId: string;
  campaignId: string;
  campaignName: string;
  faceId: string;
  faceLabel: string;
  siteId: string;
  siteCode: string;
  siteName: string;
  city: string;
  country: string;
  siteLatitude: number | null;
  siteLongitude: number | null;
  checkDate: string;
  status: PopConditionStatus;
  conditionNotes: string | null;
  latitude: number | null;
  longitude: number | null;
  capturedAt: string;
  deviceId: string | null;
  syncState: 'pending' | 'synced' | 'failed';
  integrity: PopIntegrityMetadata;
  photos: PopPhotoSummary[];
  linkedIssueId: string | null;
  createdAt: string;
}

export interface PartnerPopAssignment {
  bookingId: string;
  campaignId: string;
  campaignName: string;
  agencyOrgName: string;
  clientName: string | null;
  faceId: string;
  faceLabel: string;
  siteId: string;
  siteCode: string;
  siteName: string;
  city: string;
  format: string;
  dimensions: string;
  siteLatitude: number | null;
  siteLongitude: number | null;
  startDate: string;
  endDate: string;
  bookingStatus: string;
  checkedToday: boolean;
  latestPop: PopRecordSummary | null;
  openIssueCount: number;
}

export interface PartnerPopWorkspaceResponse {
  checkDate: string;
  assignments: PartnerPopAssignment[];
  recentChecks: PopRecordSummary[];
  summary: {
    activeFlights: number;
    checkedToday: number;
    pendingToday: number;
    flaggedCount: number;
  };
  asOf: string;
}

export interface CreatePopCheckInput {
  bookingId: string;
  checkDate?: string;
  status: PopConditionStatus;
  conditionNotes?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  capturedAt?: string | null;
  deviceId?: string | null;
  clientRecordId?: string | null;
  supersedesPopId?: string | null;
  correctionReason?: string | null;
}

export interface IssueCommentSummary {
  id: string;
  issueId: string;
  authorUserId: string;
  authorName: string;
  authorOrgName: string | null;
  body: string;
  createdAt: string;
}

export interface MonitoringIssueSummary {
  id: string;
  campaignId: string | null;
  campaignName: string | null;
  bookingId: string | null;
  popId: string | null;
  faceId: string | null;
  faceLabel: string | null;
  siteCode: string | null;
  siteName: string | null;
  city: string | null;
  type: IssueType | string;
  severity: IssueSeverity;
  status: IssueLifecycleStatus;
  ownerOrgId: string | null;
  ownerOrgName: string | null;
  summary: string;
  dueAt: string | null;
  resolvedAt: string | null;
  commentCount: number;
  comments: IssueCommentSummary[];
  originatingPop: PopRecordSummary | null;
  createdAt: string;
  updatedAt: string;
}

export interface MonitoringFaceCard {
  bookingId: string;
  faceId: string;
  faceLabel: string;
  siteId: string;
  siteCode: string;
  siteName: string;
  city: string;
  format: string;
  dimensions: string;
  partnerOrgName: string;
  startDate: string;
  endDate: string;
  bookingStatus: string;
  latestPop: PopRecordSummary | null;
  popCount: number;
  openIssueCount: number;
}

export interface CampaignCommercialValueSummary {
  currency: string;
  rackSubtotal: number;
  negotiatedSubtotal: number;
  agencySavings: number;
  savingsPct: number;
  negotiatedQuoteCount: number;
  totalQuoteCount: number;
}

export interface MonitoringCampaignSummary {
  id: string;
  name: string;
  agencyOrgName: string;
  clientOrgId: string | null;
  clientName: string | null;
  status: string;
  flightStart: string | null;
  flightEnd: string | null;
  totalFaces: number;
  verifiedFaces: number;
  intactFaces: number;
  openIssueCount: number;
  latestProofAt: string | null;
  commercialValue?: CampaignCommercialValueSummary | null;
}

export interface MonitoringOverviewResponse {
  viewerOrgType: 'brand' | 'agency' | 'media_partner' | 'platform';
  campaigns: MonitoringCampaignSummary[];
  selectedCampaignId: string | null;
  faces: MonitoringFaceCard[];
  proofs: PopRecordSummary[];
  issues: MonitoringIssueSummary[];
  summary: {
    totalActiveFaces: number;
    verifiedFaces: number;
    intactFaces: number;
    openIssues: number;
    latestProofAt: string | null;
  };
  asOf: string;
}
