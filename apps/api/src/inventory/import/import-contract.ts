import type { CreateFaceDto, CreateRateCardDto, CreateSiteDto } from '../dto/inventory.dto';

/** v2 imports drafts with five supported media kinds; the portal retains its publication policy; worksheet check formulas are never authoritative. */
export const IMPORT_CONTRACT_VERSION = 'abonten-sites-v2' as const;
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_SITES = 200;
export const IMPORT_MAX_CHILD_ROWS = 1000;
export const IMPORT_MAX_ISSUES = 500;
export const IMPORT_COLUMNS = {
  Sites: [
    'code',
    'name',
    'format',
    'type',
    'subFormat',
    'description',
    'latitude',
    'longitude',
    'address',
    'city',
    'region',
    'country',
    'marketId',
    'width',
    'height',
    'units',
    'orientationDeg',
    'viewingDistance',
    'elevation',
    'structureProvenance.source',
    'structureProvenance.method',
    'structureProvenance.collectedAt',
    'illuminationType',
    'illuminationHours',
    'permitRef',
    'permitExpiresAt',
    'rowCheck',
  ],
  Faces: [
    'siteCode',
    'faceLabel',
    'width',
    'height',
    'units',
    'area',
    'bookable',
    'printableArea',
    'bleedMm',
    'substrate',
    'fileRequirements',
    'pixelWidth',
    'pixelHeight',
    'spotLengthSeconds',
    'loopLengthSeconds',
    'spotsPerLoop',
    'proofOfPlay',
    'rowCheck',
  ],
  Rates: [
    'siteCode',
    'faceLabel',
    'currency',
    'rates.perDay',
    'rates.perWeek',
    'rates.perMonth',
    'minBookingDays',
    'effectiveFrom',
    'effectiveTo',
    'rowCheck',
  ],
  Media: ['siteCode', 'fileName', 'kind', 'capturedAt', 'missingMetadataReason', 'rowCheck'],
} as const;
export type ImportSheet = keyof typeof IMPORT_COLUMNS;
export const IMPORT_MEDIA_KINDS = ['front', 'context', 'night', 'diagram', 'board_video'] as const;
export type ImportMediaKind = (typeof IMPORT_MEDIA_KINDS)[number];
export interface ImportIssue {
  sheet: ImportSheet | 'Workbook';
  row: number;
  field: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}
export interface ImportMedia {
  row: number;
  fileName: string;
  kind: ImportMediaKind;
  capturedAt?: string;
  missingMetadataReason?: string;
}
export interface ImportSite {
  row: number;
  code: string;
  site: CreateSiteDto;
  faces: Array<{ row: number; dto: CreateFaceDto }>;
  rates: Array<{ row: number; faceLabel?: string; dto: CreateRateCardDto }>;
  media: ImportMedia[];
}
export interface ParsedImport {
  version: typeof IMPORT_CONTRACT_VERSION;
  sites: ImportSite[];
  issues: ImportIssue[];
  /** Valid inputs hash normalized facts; invalid inputs also hash source bytes to preserve error-report identity. */
  contentHash: string;
}
export const normalizeImportKey = (value: string): string => value.trim().toLowerCase();
/** Flat filenames only; no archive, URL or path extraction is supported. */
export function safeImportFileName(value: string): boolean {
  return (
    value.length <= 120 &&
    /^[A-Za-z0-9][A-Za-z0-9._ -]*\.(?:jpe?g|png|webp|mp4|webm)$/i.test(value) &&
    !value.includes('..')
  );
}
