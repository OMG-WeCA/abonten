import { createHash } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import { findMarket } from '../../common/supported-markets';
import { CreateFaceDto, CreateRateCardDto, CreateSiteDto } from '../dto/inventory.dto';
import { INVENTORY_CURRENCIES, INVENTORY_FORMATS } from '../inventory-integrity';
import { plausibilityProblems } from '../inventory-validation';
import {
  IMPORT_MAX_ISSUES,
  IMPORT_MAX_SITES,
  SIMPLE_IMPORT_CONTRACT_VERSION,
  SIMPLE_IMPORT_FIELDS,
  normalizeImportKey,
  type AiNormalizedValue,
  type ImportIssue,
  type ImportSite,
  type ParsedImport,
  type RawSpreadsheetSheet,
  type SimpleColumnMap,
  type SimpleDetectedDefaults,
  type SimpleImportField,
  type SimpleImportReview,
  type SimpleReviewIssue,
  type SimpleReviewRow,
  type SimpleStoredState,
} from './import-contract';
import type { UnrecognizedValueEntry } from './import-ai-mapper.service';
import { importDigitalProblems, importDimensionProblems } from './import-workbook';

export const SKIPPED_EXISTING_REASON =
  'Already in Abonten — existing billboard will be skipped, not overwritten';

const IGNORED_SHEET_NAMES = new Set([
  'instructions',
  'guide',
  'readme',
  'read me',
  'example',
  'examples',
  'sample',
  'notes',
  'legend',
  'dropdowns',
  'lists',
  'lookup',
  'reference',
  'cover',
  'summary',
  'aide',
  'mode demploi',
]);

const HEADER_ALIASES: Record<SimpleImportField, string[]> = {
  code: [
    'site code',
    'code',
    'code site',
    'billboard code',
    'board code',
    'ref',
    'reference',
    'site ref',
    'board ref',
    'panel ref',
    'site id',
    'board id',
    'panel id',
    'code panneau',
    'numero',
    'identifiant',
    'id',
    'ref site',
  ],
  name: [
    'site name',
    'name',
    'billboard name',
    'board name',
    'title',
    'nom',
    'nom du site',
    'nom site',
    'nom panneau',
    'designation',
    'description du site',
    'site title',
    'site',
    'site location',
    'billboard location',
    'board location',
    'emplacement',
  ],
  type: [
    'type',
    'format',
    'billboard type',
    'board type',
    'structure type',
    'media type',
    'support',
    'type de support',
    'type support',
    'type panneau',
    'format panneau',
    'category',
    'categorie',
  ],
  country: ['country', 'pays', 'market', 'marche'],
  city: ['city', 'ville', 'town', 'commune', 'localite', 'lga', 'metropole', 'city town'],
  address: [
    'location landmark',
    'location',
    'landmark',
    'address',
    'adresse',
    'repere',
    'quartier',
    'street',
    'road',
    'route',
    'avenue',
    'carrefour',
    'axe',
    'localisation',
    'site address',
    'street address',
  ],
  gps: [
    'gps',
    'gps coordinates',
    'coordinates',
    'coords',
    'coordonnees',
    'coordonnees gps',
    'lat lng',
    'lat long',
    'latitude longitude',
    'google maps',
    'maps url',
    'map link',
    'location pin',
    'pin',
    'geo',
  ],
  latitude: ['latitude', 'lat'],
  longitude: ['longitude', 'lng', 'lon', 'long'],
  size: [
    'size',
    'dim',
    'dims',
    'dimensions',
    'dimension',
    'taille',
    'board size',
    'format taille',
    'w x h',
    'l x h',
    'size m',
    'size ft',
    'dimensions m',
    'dimensions ft',
  ],
  width: ['width', 'largeur', 'w', 'width m', 'width ft', 'w m', 'w ft', 'largeur m', 'largeur ft'],
  height: [
    'height',
    'hauteur',
    'h',
    'height m',
    'height ft',
    'h m',
    'h ft',
    'hauteur m',
    'hauteur ft',
  ],
  unit: ['unit', 'units', 'unite', 'unites', 'uom', 'm ft', 'm or ft', 'dimension unit'],
  faces: [
    'faces',
    'face',
    'face count',
    'no of faces',
    'number of faces',
    'nombre de faces',
    'nb faces',
    'face label',
    'side',
    'sides',
    'panels',
    'panneaux',
  ],
  lighting: [
    'lighting',
    'illumination',
    'illumination type',
    'eclairage',
    'type declairage',
    'lit',
    'lit unlit',
    'light',
  ],
  monthlyRate: [
    'monthly rate',
    'rate',
    'monthly price',
    'price',
    'tarif',
    'tarif mensuel',
    'prix',
    'prix mensuel',
    'cost',
    'monthly cost',
    'rack rate',
    'rate month',
    'rate mo',
    'rate per month',
    'per month',
    'cout mensuel',
    'loyer mensuel',
    'montant',
    'monthly rate ngn',
    'monthly rate ghs',
    'monthly rate usd',
    'monthly rate eur',
    'monthly rate xof',
    'monthly rate xaf',
    'monthly rate fcfa',
    'tarif fcfa',
    'tarif mensuel fcfa',
    'rate ngn',
    'rate ghs',
    'rate fcfa',
  ],
  currency: ['currency', 'devise', 'curr', 'monnaie'],
  notes: [
    'notes',
    'note',
    'remarks',
    'remarques',
    'comment',
    'comments',
    'commentaires',
    'observations',
    'description',
    'facing',
    'direction',
    'traffic',
  ],
  ledResolution: [
    'screen resolution led',
    'screen resolution',
    'resolution',
    'pixel resolution',
    'pixels',
    'led resolution',
    'led res',
    'screen res',
    'pixel res',
    'resolution ecran',
    'resolution led',
    'pixel size',
    'px',
  ],
  ledLoop: [
    'spot loop led',
    'spot loop',
    'loop',
    'spot',
    'led loop',
    'boucle',
    'spot boucle',
    'dwell loop',
    'loop specs',
    'slots',
    'slot',
  ],
};

const CITY_COUNTRY_HINTS: Record<string, string> = {
  lagos: 'Nigeria',
  abuja: 'Nigeria',
  'port harcourt': 'Nigeria',
  kano: 'Nigeria',
  ibadan: 'Nigeria',
  'benin city': 'Nigeria',
  kaduna: 'Nigeria',
  enugu: 'Nigeria',
  abeokuta: 'Nigeria',
  warri: 'Nigeria',
  asaba: 'Nigeria',
  owerri: 'Nigeria',
  uyo: 'Nigeria',
  calabar: 'Nigeria',
  ikeja: 'Nigeria',
  lekki: 'Nigeria',
  ikoyi: 'Nigeria',
  'victoria island': 'Nigeria',
  accra: 'Ghana',
  kumasi: 'Ghana',
  takoradi: 'Ghana',
  sekondi: 'Ghana',
  tema: 'Ghana',
  tamale: 'Ghana',
  'cape coast': 'Ghana',
  douala: 'Cameroon',
  yaounde: 'Cameroon',
  bafoussam: 'Cameroon',
  garoua: 'Cameroon',
  bamenda: 'Cameroon',
  limbe: 'Cameroon',
  kribi: 'Cameroon',
  cotonou: 'Benin',
  'porto novo': 'Benin',
  parakou: 'Benin',
  abomey: 'Benin',
  ouidah: 'Benin',
  abidjan: "Côte d'Ivoire",
  yamoussoukro: "Côte d'Ivoire",
  bouake: "Côte d'Ivoire",
  'san pedro': "Côte d'Ivoire",
  daloa: "Côte d'Ivoire",
  korhogo: "Côte d'Ivoire",
  cocody: "Côte d'Ivoire",
  plateau: "Côte d'Ivoire",
  marcory: "Côte d'Ivoire",
};

function foldText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function cleanHeaderLabel(raw: string | number | boolean | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  const text = String(raw).trim();
  if (!text) return '';
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length <= 1) return lines[0] ?? '';
  const first = lines[0];
  const second = lines[1];
  if (
    first.endsWith('*') ||
    matchHeaderSingle(first) !== null ||
    /^(?:e\.?g\.?|pick from|unique ref|road,|number only|m or ft|1[–-]4|numbers only|needed if|facing,|digital only)/i.test(
      second,
    )
  ) {
    return first;
  }
  return lines.join(' ');
}

function matchHeaderSingle(text: string): SimpleImportField | null {
  const cleaned = foldText(text.replace(/\*/g, ''));
  if (!cleaned) return null;
  for (const field of SIMPLE_IMPORT_FIELDS) {
    if (HEADER_ALIASES[field].includes(cleaned)) return field;
  }
  // Strip trailing parenthetical currency/unit hints like "Monthly Rate (NGN)" or "Width (m)"
  const withoutParens = foldText(text.replace(/\*/g, '').replace(/\([^)]*\)/g, ' '));
  if (withoutParens && withoutParens !== cleaned) {
    for (const field of SIMPLE_IMPORT_FIELDS) {
      if (HEADER_ALIASES[field].includes(withoutParens)) return field;
    }
  }
  return null;
}

export function matchHeaderToField(raw: string | number | boolean | null | undefined): SimpleImportField | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? '';
  if (firstLine) {
    const matched = matchHeaderSingle(firstLine);
    if (matched) return matched;
  }
  return matchHeaderSingle(text.replace(/\r?\n/g, ' '));
}

export function extractRawHeaders(sheet: RawSpreadsheetSheet, headerRow: number): string[] {
  const row = sheet.rows.find((r) => r.rowNumber === headerRow);
  const maxCols = Math.max(
    row?.values.length ?? 0,
    ...sheet.rows.slice(0, 25).map((r) => r.values.length),
  );
  const headers: string[] = [];
  for (let i = 0; i < maxCols; i++) {
    headers.push(cleanHeaderLabel(row?.values[i]));
  }
  while (headers.length > 0 && !headers[headers.length - 1]) headers.pop();
  return headers;
}

export function matchHeadersForRow(
  sheet: RawSpreadsheetSheet,
  headerRow: number,
): SimpleColumnMap {
  const row = sheet.rows.find((r) => r.rowNumber === headerRow);
  const map: SimpleColumnMap = {};
  for (const field of SIMPLE_IMPORT_FIELDS) map[field] = null;
  if (!row) return map;
  const usedFields = new Set<SimpleImportField>();
  for (let colIdx = 0; colIdx < row.values.length; colIdx++) {
    const field = matchHeaderToField(row.values[colIdx]);
    if (field && !usedFields.has(field)) {
      usedFields.add(field);
      map[field] = colIdx;
    }
  }
  return map;
}

export interface DetectedLayout {
  sheetName: string;
  headerRow: number;
  columnMap: SimpleColumnMap;
  detectedDefaults: {
    country: string | null;
    unit: 'm' | 'ft' | null;
    currency: string | null;
  };
  highConfidence: boolean;
}

function inferDefaultsFromContext(
  sheet: RawSpreadsheetSheet,
  headerRow: number,
  columnMap: SimpleColumnMap,
): { country: string | null; unit: 'm' | 'ft' | null; currency: string | null } {
  let unit: 'm' | 'ft' | null = null;
  let currency: string | null = null;
  let sawCfaHeader = false;
  let country: string | null = null;

  const hRow = sheet.rows.find((r) => r.rowNumber === headerRow);
  if (hRow) {
    for (const colField of ['width', 'height', 'size'] as const) {
      const idx = columnMap[colField];
      if (idx == null) continue;
      const label = String(hRow.values[idx] ?? '');
      if (/\(\s*(?:m|metres?|meters?|mètres?)\s*\)/i.test(label)) unit = 'm';
      else if (/\(\s*(?:ft|feet|pieds?)\s*\)/i.test(label)) unit = 'ft';
    }
    const rateIdx = columnMap.monthlyRate;
    if (rateIdx != null) {
      const label = String(hRow.values[rateIdx] ?? '');
      if (/\bNGN\b|₦/i.test(label)) currency = 'NGN';
      else if (/\bGHS\b|\bGHC\b|GH¢|₵/i.test(label)) currency = 'GHS';
      else if (/\bXOF\b/i.test(label)) currency = 'XOF';
      else if (/\bXAF\b/i.test(label)) currency = 'XAF';
      else if (/\bUSD\b|\$/i.test(label)) currency = 'USD';
      else if (/\bEUR\b|€/i.test(label)) currency = 'EUR';
      else if (/\bF?CFA\b/i.test(label)) sawCfaHeader = true;
    }
  }

  // Look for country clues from city column values if no Country column is mapped.
  const dataRows = sheet.rows.filter((r) => r.rowNumber > headerRow);
  const countryVotes = new Map<string, number>();
  if (columnMap.country == null && columnMap.city != null) {
    for (const row of dataRows.slice(0, 50)) {
      const cityRaw = row.values[columnMap.city];
      if (typeof cityRaw !== 'string' || !cityRaw.trim()) continue;
      const folded = foldText(cityRaw);
      const hit =
        CITY_COUNTRY_HINTS[folded] ??
        Object.entries(CITY_COUNTRY_HINTS).find(([k]) => folded.includes(k))?.[1];
      if (hit) countryVotes.set(hit, (countryVotes.get(hit) ?? 0) + 1);
    }
  }
  if (countryVotes.size === 1) {
    country = [...countryVotes.keys()][0];
  } else if (countryVotes.size === 0 && columnMap.country == null) {
    // Check sheet name and pre-header title rows.
    const banner = [
      sheet.name,
      ...sheet.rows
        .filter((r) => r.rowNumber < headerRow)
        .flatMap((r) => r.values.filter((v): v is string => typeof v === 'string')),
    ].join(' ');
    const foldedBanner = foldText(banner);
    const hits = new Set<string>();
    for (const [city, market] of Object.entries(CITY_COUNTRY_HINTS)) {
      if (new RegExp(`\\b${city}\\b`).test(foldedBanner)) hits.add(market);
    }
    for (const alias of ['nigeria', 'ghana', 'cameroon', 'cameroun', 'benin', 'cote divoire', 'ivory coast']) {
      if (new RegExp(`\\b${alias}\\b`).test(foldedBanner)) {
        const m = findMarket(alias);
        if (m) hits.add(m.name);
      }
    }
    if (hits.size === 1) country = [...hits][0];
  }

  if (sawCfaHeader && !currency && country) {
    if (country === 'Benin' || country === "Côte d'Ivoire") currency = 'XOF';
    else if (country === 'Cameroon') currency = 'XAF';
  }

  return { country, unit, currency };
}

export function detectSimpleLayout(
  sheets: RawSpreadsheetSheet[],
  isKnownSimpleTemplate: boolean,
): DetectedLayout {
  const nonEmptySheets = sheets.filter((s) => s.rows.length > 0);
  const candidates = nonEmptySheets.filter(
    (s) => !IGNORED_SHEET_NAMES.has(foldText(s.name)),
  );
  const searchSheets = candidates.length ? candidates : nonEmptySheets.length ? nonEmptySheets : sheets;

  let best: DetectedLayout = {
    sheetName: searchSheets[0]?.name ?? sheets[0]?.name ?? 'Sheet1',
    headerRow: searchSheets[0]?.rows[0]?.rowNumber ?? 1,
    columnMap: matchHeadersForRow(searchSheets[0] ?? { name: 'Sheet1', rows: [] }, 1),
    detectedDefaults: { country: null, unit: null, currency: null },
    highConfidence: false,
  };
  let bestScore = -1;

  for (const sheet of searchSheets) {
    const headerCandidates = sheet.rows.slice(0, 15);
    for (const row of headerCandidates) {
      const colMap = matchHeadersForRow(sheet, row.rowNumber);
      const matchedFields = SIMPLE_IMPORT_FIELDS.filter((f) => colMap[f] !== null && colMap[f] !== undefined);
      const dataRowsAfter = sheet.rows.filter((r) => r.rowNumber > row.rowNumber).length;
      const coreScore =
        (colMap.name != null ? 25 : 0) +
        (colMap.gps != null || (colMap.latitude != null && colMap.longitude != null) ? 25 : 0) +
        (colMap.size != null || (colMap.width != null && colMap.height != null) ? 25 : 0) +
        (colMap.type != null ? 15 : 0) +
        (colMap.city != null ? 15 : 0) +
        (colMap.country != null ? 10 : 0) +
        (colMap.monthlyRate != null ? 10 : 0);
      const score = matchedFields.length * 10 + coreScore + (dataRowsAfter > 0 ? 15 : 0);
      if (score > bestScore) {
        bestScore = score;
        const hasGps = colMap.gps != null || (colMap.latitude != null && colMap.longitude != null);
        const hasDims = colMap.size != null || (colMap.width != null && colMap.height != null);
        const mappedColIndices = new Set(
          Object.values(colMap).filter((v): v is number => typeof v === 'number'),
        );
        const nonEmptyHeaders = row.values.filter((v) => String(v ?? '').trim().length > 0).length;
        const unmappedHeaderCount = Math.max(0, nonEmptyHeaders - mappedColIndices.size);
        const highConfidence =
          (isKnownSimpleTemplate && matchedFields.length >= 10) ||
          (colMap.name != null &&
            hasGps &&
            hasDims &&
            colMap.type != null &&
            colMap.city != null &&
            unmappedHeaderCount === 0);
        best = {
          sheetName: sheet.name,
          headerRow: row.rowNumber,
          columnMap: colMap,
          detectedDefaults: isKnownSimpleTemplate
            ? { country: null, unit: null, currency: null }
            : inferDefaultsFromContext(sheet, row.rowNumber, colMap),
          highConfidence,
        };
      }
    }
  }

  return best;
}

/* -------------------------------------------------------------------------- */
/*                         Tolerant Value Parsers                             */
/* -------------------------------------------------------------------------- */

interface ParsedType {
  format: string;
  siteType: string;
  label: string;
}

const TYPE_MAP: Record<string, ParsedType> = {
  billboard: { format: 'static', siteType: 'billboard', label: 'Billboard' },
  static: { format: 'static', siteType: 'billboard', label: 'Billboard' },
  'static billboard': { format: 'static', siteType: 'billboard', label: 'Billboard' },
  panneau: { format: 'static', siteType: 'billboard', label: 'Billboard' },
  'panneau fixe': { format: 'static', siteType: 'billboard', label: 'Billboard' },
  'panneau classique': { format: 'static', siteType: 'billboard', label: 'Billboard' },
  'affichage classique': { format: 'static', siteType: 'billboard', label: 'Billboard' },
  '4x3': { format: 'static', siteType: 'billboard', label: 'Billboard' },
  '12x3': { format: 'static', siteType: 'billboard', label: 'Billboard' },
  hoarding: { format: 'static', siteType: 'billboard', label: 'Billboard' },
  bulletin: { format: 'static', siteType: 'billboard', label: 'Billboard' },
  rooftop: { format: 'static', siteType: 'billboard', label: 'Billboard' },
  unipole: { format: 'static', siteType: 'unipole', label: 'Unipole' },
  monopole: { format: 'static', siteType: 'unipole', label: 'Unipole' },
  monopoteau: { format: 'static', siteType: 'unipole', label: 'Unipole' },
  'static unipole': { format: 'static', siteType: 'unipole', label: 'Unipole' },
  'double sided unipole': { format: 'static', siteType: 'unipole', label: 'Unipole' },
  gantry: { format: 'static', siteType: 'gantry', label: 'Gantry' },
  portique: { format: 'static', siteType: 'gantry', label: 'Gantry' },
  'overhead gantry': { format: 'static', siteType: 'gantry', label: 'Gantry' },
  'highway gantry': { format: 'static', siteType: 'gantry', label: 'Gantry' },
  passerelle: { format: 'static', siteType: 'gantry', label: 'Gantry' },
  spectacular: { format: 'static', siteType: 'spectacular', label: 'Spectacular' },
  spectaculaire: { format: 'static', siteType: 'spectacular', label: 'Spectacular' },
  superboard: { format: 'static', siteType: 'spectacular', label: 'Spectacular' },
  megaboard: { format: 'static', siteType: 'spectacular', label: 'Spectacular' },
  'mega board': { format: 'static', siteType: 'spectacular', label: 'Spectacular' },
  'led screen': { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  'ecran led': { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  'digital led': { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  digital_led: { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  digital: { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  led: { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  dooh: { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  'led billboard': { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  'digital billboard': { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  'panneau led': { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  'panneau digital': { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  'ecran digital': { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  'ecran numerique': { format: 'digital_led', siteType: 'billboard', label: 'LED Screen' },
  'led unipole': { format: 'digital_led', siteType: 'unipole', label: 'LED Unipole' },
  'digital unipole': { format: 'digital_led', siteType: 'unipole', label: 'LED Unipole' },
  'unipole led': { format: 'digital_led', siteType: 'unipole', label: 'LED Unipole' },
  'monopole led': { format: 'digital_led', siteType: 'unipole', label: 'LED Unipole' },
  'led gantry': { format: 'digital_led', siteType: 'gantry', label: 'LED Screen' },
  'digital gantry': { format: 'digital_led', siteType: 'gantry', label: 'LED Screen' },
  'wall wrap': { format: 'mural', siteType: 'building_wrap', label: 'Wall Wrap' },
  bache: { format: 'mural', siteType: 'building_wrap', label: 'Wall Wrap' },
  'bache murale': { format: 'mural', siteType: 'building_wrap', label: 'Wall Wrap' },
  mural: { format: 'mural', siteType: 'building_wrap', label: 'Wall Wrap' },
  'building wrap': { format: 'mural', siteType: 'building_wrap', label: 'Wall Wrap' },
  building_wrap: { format: 'mural', siteType: 'building_wrap', label: 'Wall Wrap' },
  'wall drape': { format: 'mural', siteType: 'building_wrap', label: 'Wall Wrap' },
  wallscape: { format: 'mural', siteType: 'building_wrap', label: 'Wall Wrap' },
  'habillage mural': { format: 'mural', siteType: 'building_wrap', label: 'Wall Wrap' },
  facade: { format: 'mural', siteType: 'building_wrap', label: 'Wall Wrap' },
  trivision: { format: 'tri_vision', siteType: 'billboard', label: 'Tri-vision' },
  'tri vision': { format: 'tri_vision', siteType: 'billboard', label: 'Tri-vision' },
  tri_vision: { format: 'tri_vision', siteType: 'billboard', label: 'Tri-vision' },
  prismatic: { format: 'tri_vision', siteType: 'billboard', label: 'Tri-vision' },
  deroulant: { format: 'tri_vision', siteType: 'billboard', label: 'Tri-vision' },
  'street furniture': { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  street_furniture: { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  'mobilier urbain': { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  'bus shelter': { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  abribus: { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  kiosk: { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  kiosque: { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  'lamp pole': { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  'lamp post': { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  lamppost: { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  mupi: { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  totem: { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  citylight: { format: 'street_furniture', siteType: 'other', label: 'Street Furniture' },
  transit: { format: 'transit', siteType: 'other', label: 'Transit' },
  transport: { format: 'transit', siteType: 'other', label: 'Transit' },
  bus: { format: 'transit', siteType: 'other', label: 'Transit' },
  brt: { format: 'transit', siteType: 'other', label: 'Transit' },
  airport: { format: 'transit', siteType: 'other', label: 'Transit' },
  aeroport: { format: 'transit', siteType: 'other', label: 'Transit' },
  '3d': { format: '3d', siteType: 'billboard', label: '3D' },
  '3d billboard': { format: '3d', siteType: 'billboard', label: '3D' },
  '3d anamorphic': { format: '3d', siteType: 'billboard', label: '3D' },
  anamorphic: { format: '3d', siteType: 'billboard', label: '3D' },
};

export function parseSimpleType(raw: string): ParsedType | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if ((INVENTORY_FORMATS as readonly string[]).includes(trimmed)) {
    return (
      TYPE_MAP[trimmed] ?? {
        format: trimmed,
        siteType: 'billboard',
        label: trimmed,
      }
    );
  }
  const folded = foldText(trimmed);
  return TYPE_MAP[folded] ?? null;
}

export function parseLighting(raw: string): string | null {
  const folded = foldText(raw);
  if (!folded) return null;
  if (['none', 'unlit', 'non lit', 'no', 'aucun', 'non eclaire', 'sans eclairage', 'daylight', 'n a'].includes(folded))
    return 'none';
  if (['front lit', 'frontlit', 'lit', 'eclaire', 'eclairage frontal', 'projecteur', 'floodlight', 'spotlight', 'yes', 'oui'].includes(folded))
    return 'front_lit';
  if (['back lit', 'backlit', 'retroeclaire', 'retro eclaire', 'lightbox', 'caisson lumineux'].includes(folded))
    return 'back_lit';
  if (['edge lit', 'edgelit'].includes(folded)) return 'edge_lit';
  if (['led', 'digital', 'digital led', 'ecran led'].includes(folded)) return 'led';
  return null;
}

export function parseUnit(raw: string): 'm' | 'ft' | null {
  const folded = foldText(raw);
  if (['m', 'meter', 'meters', 'metre', 'metres', 'mtr', 'mtrs'].includes(folded)) return 'm';
  if (['ft', 'feet', 'foot', 'pied', 'pieds'].includes(folded) || raw.trim() === "'") return 'ft';
  return null;
}

function parseLocaleNumber(raw: string | number | boolean | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const s = raw.trim().replace(/\s+/g, '');
  if (!s) return null;
  // Single comma decimal like "4,5" or "6,4531"
  if (/^[+-]?\d+,\d+$/.test(s)) {
    const n = Number(s.replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  // Standard number or thousands-comma number like "1,200.5"
  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s)) {
    const n = Number(s.replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function parseSizeString(
  raw: string,
): { width: number; height: number; unit: 'm' | 'ft' | null } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m =
    /^\s*(\d+(?:[.,]\d+)?)\s*(m|metres?|meters?|mètres?|ft|feet|pieds?|')?\s*(?:x|×|\*|by)\s*(\d+(?:[.,]\d+)?)\s*(m|metres?|meters?|mètres?|ft|feet|pieds?|')?\s*$/i.exec(
      trimmed,
    );
  if (!m) return null;
  const width = Number(m[1].replace(',', '.'));
  const height = Number(m[3].replace(',', '.'));
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) return null;
  const u1 = m[2] ? parseUnit(m[2]) : null;
  const u2 = m[4] ? parseUnit(m[4]) : null;
  if (u1 && u2 && u1 !== u2) return null;
  return { width, height, unit: u1 ?? u2 ?? null };
}

export type ParsedGpsResult =
  | { ok: true; latitude: number; longitude: number }
  | { ok: false; code: 'shortened_maps_url' | 'invalid_gps'; message: string };

function parseDmsPart(part: string): { value: number; hemi: 'N' | 'S' | 'E' | 'W' } | null {
  const m =
    /^\s*([NSEW])?\s*(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['′’]\s*(?:(\d{1,2}(?:[.,]\d+)?)\s*["″”]?)?\s*([NSEW])?\s*$/i.exec(
      part,
    );
  if (!m) return null;
  const hemiRaw = (m[1] || m[5] || '').toUpperCase();
  if (!['N', 'S', 'E', 'W'].includes(hemiRaw)) return null;
  const deg = Number(m[2]);
  const min = Number(m[3]);
  const sec = m[4] ? Number(m[4].replace(',', '.')) : 0;
  if (min >= 60 || sec >= 60) return null;
  let val = deg + min / 60 + sec / 3600;
  if (hemiRaw === 'S' || hemiRaw === 'W') val = -val;
  return { value: Number(val.toFixed(6)), hemi: hemiRaw as 'N' | 'S' | 'E' | 'W' };
}

export function parseGpsString(raw: string): ParsedGpsResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, code: 'invalid_gps', message: 'Enter GPS coordinates or a full Google Maps URL.' };
  }
  if (/(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)/i.test(trimmed)) {
    return {
      ok: false,
      code: 'shortened_maps_url',
      message:
        'Shortened Google Maps links cannot be read automatically. Open the link and paste the full URL or latitude, longitude.',
    };
  }
  // Full Google Maps URL: prefer exact pin (!3d...!4d...), then @lat,lng, then query param.
  if (/^https?:\/\//i.test(trimmed) || /google\.[^/]+\/maps/i.test(trimmed)) {
    const pin = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(trimmed);
    if (pin) return { ok: true, latitude: Number(pin[1]), longitude: Number(pin[2]) };
    const at = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(trimmed);
    if (at) return { ok: true, latitude: Number(at[1]), longitude: Number(at[2]) };
    const q = /[?&](?:q|query|ll|destination|center)=(-?\d+(?:\.\d+)?)(?:%2C|,|\s*\+\s*|\s+)(-?\d+(?:\.\d+)?)/i.exec(
      trimmed,
    );
    if (q) return { ok: true, latitude: Number(q[1]), longitude: Number(q[2]) };
    return {
      ok: false,
      code: 'invalid_gps',
      message: 'Could not read coordinates from this URL. Paste latitude, longitude (e.g. 6.4531, 3.3958).',
    };
  }

  // DMS coordinates e.g. 6°27'11"N 3°23'44"E
  if (/[°º]/.test(trimmed)) {
    const dmsTokens = trimmed.match(
      /[NSEW]?\s*\d{1,3}\s*[°º]\s*\d{1,2}\s*['′’]\s*(?:\d{1,2}(?:[.,]\d+)?\s*["″”]?)?\s*[NSEW]?/gi,
    );
    if (dmsTokens && dmsTokens.length === 2) {
      const a = parseDmsPart(dmsTokens[0]);
      const b = parseDmsPart(dmsTokens[1]);
      if (a && b) {
        if ((a.hemi === 'N' || a.hemi === 'S') && (b.hemi === 'E' || b.hemi === 'W')) {
          return { ok: true, latitude: a.value, longitude: b.value };
        }
        if ((a.hemi === 'E' || a.hemi === 'W') && (b.hemi === 'N' || b.hemi === 'S')) {
          return { ok: true, latitude: b.value, longitude: a.value };
        }
      }
    }
  }

  // Semicolon separated with possible decimal commas: "6,4531; 3,3958"
  const semi = /^\s*([+-]?\d+(?:[.,]\d+)?)\s*;\s*([+-]?\d+(?:[.,]\d+)?)\s*$/.exec(trimmed);
  if (semi) {
    return {
      ok: true,
      latitude: Number(semi[1].replace(',', '.')),
      longitude: Number(semi[2].replace(',', '.')),
    };
  }

  // Decimal pair with optional N/S/E/W or labels: "6.4531, 3.3958" or "6.4531N 3.3958E"
  const dec =
    /^\s*(?:lat(?:itude)?\s*[:=]?\s*)?([+-]?\d+(?:\.\d+)?)\s*([NS])?\s*(?:[,;/\s]+(?:lon(?:gitude)?|lng)\s*[:=]?\s*|[,/\s]+)\s*([+-]?\d+(?:\.\d+)?)\s*([EW])?\s*$/i.exec(
      trimmed,
    );
  if (dec) {
    let lat = Number(dec[1]);
    let lng = Number(dec[3]);
    if (dec[2]?.toUpperCase() === 'S') lat = -Math.abs(lat);
    if (dec[4]?.toUpperCase() === 'W') lng = -Math.abs(lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { ok: true, latitude: lat, longitude: lng };
  }

  return {
    ok: false,
    code: 'invalid_gps',
    message: 'Enter GPS as latitude, longitude (e.g. 6.4531, 3.3958), DMS, or a full Google Maps URL.',
  };
}

export function resolveCurrencyToken(
  raw: string,
  country: string | null,
): { currency: string | null; ambiguousCfa?: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { currency: null };
  const upper = trimmed.toUpperCase().replace(/\s+/g, '');
  if ((INVENTORY_CURRENCIES as readonly string[]).includes(upper)) return { currency: upper };
  if (/^(?:₦|NGN|NAIRA|N)$/i.test(upper)) return { currency: 'NGN' };
  if (/^(?:GH¢|GHC|GHS|₵|CEDIS?)$/i.test(upper)) return { currency: 'GHS' };
  if (/^(?:USD|US\$|\$|DOLLARS?)$/i.test(upper)) return { currency: 'USD' };
  if (/^(?:EUR|€|EUROS?)$/i.test(upper)) return { currency: 'EUR' };
  if (/^(?:FCFA|CFA|XOF\/XAF|CFAF)$/i.test(upper)) {
    if (country === 'Benin' || country === "Côte d'Ivoire") return { currency: 'XOF' };
    if (country === 'Cameroon') return { currency: 'XAF' };
    return { currency: null, ambiguousCfa: true };
  }
  return { currency: null };
}

export function parseMonthlyRate(
  raw: string | number | boolean | null | undefined,
  country: string | null,
): { amount: number | null; currency: string | null; ambiguousCfa?: boolean; invalid?: boolean } {
  if (raw === null || raw === undefined || raw === '') return { amount: null, currency: null };
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return { amount: null, currency: null, invalid: true };
    return { amount: raw, currency: null };
  }
  if (typeof raw !== 'string') return { amount: null, currency: null, invalid: true };
  let text = raw.trim();
  if (!text || /^[-—–]+$|^n\/?a$|^tbd$|^poa$/i.test(text)) return { amount: null, currency: null };

  // Strip common period suffixes like /month, /mo, /mois, per month, pm
  text = text.replace(/\s*(?:\/|\bper\b|\bpar\b)\s*(?:month|mo|mth|mois)\b|\bpm\b/gi, '').trim();

  let detectedCurrency: string | null = null;
  let ambiguousCfa = false;
  const currencyPatterns: Array<[RegExp, string]> = [
    [/₦|\bNGN\b|\bN(?=\s*\d)/i, 'NGN'],
    [/GH¢|₵|\bGHS\b|\bGHC\b/i, 'GHS'],
    [/\bXOF\b/i, 'XOF'],
    [/\bXAF\b/i, 'XAF'],
    [/\bF\s*\.?\s*CFA\b|\bFCFA\b|\bCFA\b/i, 'CFA'],
    [/\bUS\$|\bUSD\b|\$/i, 'USD'],
    [/\bEUR\b|€/i, 'EUR'],
  ];
  for (const [pattern, token] of currencyPatterns) {
    if (pattern.test(text)) {
      const resolved = resolveCurrencyToken(token, country);
      if (resolved.currency) detectedCurrency = resolved.currency;
      if (resolved.ambiguousCfa) ambiguousCfa = true;
      text = text.replace(pattern, ' ').trim();
      break;
    }
  }

  // Handle shorthand 2.5M / 1,5m / 450k
  const shortMatch = /^([0-9]+(?:[.,][0-9]+)?)\s*([mMkK])$/.exec(text.replace(/\s+/g, ''));
  if (shortMatch) {
    const base = Number(shortMatch[1].replace(',', '.'));
    const mult = shortMatch[2].toLowerCase() === 'm' ? 1_000_000 : 1_000;
    const amount = Math.round(base * mult * 100) / 100;
    if (Number.isFinite(amount) && amount > 0) {
      return { amount, currency: detectedCurrency, ...(ambiguousCfa ? { ambiguousCfa } : {}) };
    }
  }

  // Strip spaces (e.g. "2 400 000") and thousands separators ("2,400,000" or "2.400.000")
  const compact = text.replace(/[\s\u00a0]/g, '');
  let normalized = compact;
  if (/^\d{1,3}(?:\.\d{3})+$/.test(compact)) {
    normalized = compact.replace(/\./g, '');
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(compact)) {
    normalized = compact.replace(/,/g, '');
  } else if (/^\d+,\d{1,2}$/.test(compact)) {
    normalized = compact.replace(',', '.');
  }
  if (/^\d+(?:\.\d+)?$/.test(normalized)) {
    const amount = Number(normalized);
    if (Number.isFinite(amount) && amount > 0) {
      return { amount, currency: detectedCurrency, ...(ambiguousCfa ? { ambiguousCfa } : {}) };
    }
  }

  return { amount: null, currency: detectedCurrency, invalid: true, ...(ambiguousCfa ? { ambiguousCfa } : {}) };
}

export function parseFacesValue(
  raw: string | number | boolean | null | undefined,
):
  | { mode: 'count'; count: number; display: string }
  | { mode: 'label'; label: string; display: string }
  | { mode: 'error'; code: string; message: string; display: string } {
  if (raw === null || raw === undefined || raw === '') {
    return { mode: 'count', count: 1, display: '1' };
  }
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= 1 && raw <= 4) {
      return { mode: 'count', count: raw, display: String(raw) };
    }
    return {
      mode: 'error',
      code: 'faces_range',
      message: 'Enter 1 to 4 faces, or list separate rows with face labels.',
      display: String(raw),
    };
  }
  const text = String(raw).trim();
  if (!text) return { mode: 'count', count: 1, display: '1' };

  const intMatch = /^(\d+)(?:\s*(?:faces?|sides?|panneaux?))?$/i.exec(text);
  if (intMatch) {
    const n = Number(intMatch[1]);
    if (n >= 1 && n <= 4) return { mode: 'count', count: n, display: String(n) };
    return {
      mode: 'error',
      code: 'faces_range',
      message: 'Enter 1 to 4 faces, or list separate rows with face labels.',
      display: text,
    };
  }
  const folded = foldText(text);
  if (['single', 'single sided', 'single face', 'mono face', 'simple face', 'one', '1 sided'].includes(folded))
    return { mode: 'count', count: 1, display: '1' };
  if (
    [
      'double',
      'double sided',
      'double face',
      'two',
      'two sided',
      '2 sided',
      'both',
      'both sides',
      'front and back',
      'front back',
      'back to back',
      'b2b',
      'recto verso',
    ].includes(folded)
  )
    return { mode: 'count', count: 2, display: '2' };
  if (['triple', 'three', '3 sided', 'tri face'].includes(folded))
    return { mode: 'count', count: 3, display: '3' };
  if (['quad', 'four', '4 sided'].includes(folded))
    return { mode: 'count', count: 4, display: '4' };

  if (text.length > 20) {
    return {
      mode: 'error',
      code: 'face_label_length',
      message: 'Face labels must be at most 20 characters (or enter 1–4).',
      display: text,
    };
  }
  return { mode: 'label', label: text, display: text };
}

export function parseLedResolution(raw: string): { pixelWidth: number; pixelHeight: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m = /^(\d{2,6})\s*(?:px)?\s*(?:x|×|\*|by)\s*(\d{2,6})\s*(?:px)?$/i.exec(trimmed);
  if (!m) return null;
  const pixelWidth = Number(m[1]);
  const pixelHeight = Number(m[2]);
  if (
    !Number.isInteger(pixelWidth) ||
    pixelWidth < 1 ||
    pixelWidth > 2147483647 ||
    !Number.isInteger(pixelHeight) ||
    pixelHeight < 1 ||
    pixelHeight > 2147483647
  ) {
    return null;
  }
  return { pixelWidth, pixelHeight };
}

export function parseLedLoop(
  raw: string,
): { spotLengthSeconds: number; loopLengthSeconds: number; spotsPerLoop: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Standard 3-part format: "10s / 60s / 6 spots", "10/60/6", "10 sec, 60 sec, 6 slots"
  const m =
    /^(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds?)?\s*[/,|;-]\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds?)?\s*[/,|;-]\s*(\d+)\s*(?:spots?|slots?|ads?)?$/i.exec(
      trimmed,
    );
  if (!m) return null;
  const spotLengthSeconds = Number(m[1]);
  const loopLengthSeconds = Number(m[2]);
  const spotsPerLoop = Number(m[3]);
  if (
    !Number.isFinite(spotLengthSeconds) ||
    spotLengthSeconds <= 0 ||
    !Number.isFinite(loopLengthSeconds) ||
    loopLengthSeconds <= 0 ||
    !Number.isInteger(spotsPerLoop) ||
    spotsPerLoop < 1 ||
    spotsPerLoop > 2147483647
  ) {
    return null;
  }
  return { spotLengthSeconds, loopLengthSeconds, spotsPerLoop };
}

function generateDeterministicCode(
  city: string,
  name: string,
  latitude: number | null,
  longitude: number | null,
): string {
  const cityLetters = city
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
  const prefix = (cityLetters.slice(0, 3) || 'OOH').padEnd(3, 'X');
  const payload = [
    city.trim().toLowerCase(),
    name.trim().toLowerCase(),
    latitude != null && Number.isFinite(latitude) ? latitude.toFixed(5) : '',
    longitude != null && Number.isFinite(longitude) ? longitude.toFixed(5) : '',
  ].join('|');
  const digest = createHash('sha256').update(payload).digest('hex').slice(0, 6).toUpperCase();
  return `IMP-${prefix}-${digest}`;
}

/* -------------------------------------------------------------------------- */
/*                    Collect Unrecognized Values for AI                      */
/* -------------------------------------------------------------------------- */

export function collectUnrecognizedValues(
  sheet: RawSpreadsheetSheet,
  headerRow: number,
  columnMap: SimpleColumnMap,
  defaultCountry: string | null,
): UnrecognizedValueEntry[] {
  const entries = new Map<string, UnrecognizedValueEntry>();
  const add = (field: UnrecognizedValueEntry['field'], raw: string, countryHint?: string | null) => {
    const trimmed = raw.trim();
    if (!trimmed || entries.size >= 60) return;
    const key = `${field}:${trimmed.toLowerCase()}`;
    if (!entries.has(key)) entries.set(key, { key, field, raw: trimmed, countryHint: countryHint ?? null });
  };

  for (const row of sheet.rows) {
    if (row.rowNumber <= headerRow) continue;
    const cellStr = (f: SimpleImportField): string => {
      const idx = columnMap[f];
      if (idx == null) return '';
      const v = row.values[idx];
      return v == null ? '' : String(v).trim();
    };

    const rawCountry = cellStr('country');
    const resolvedCountry = (rawCountry ? findMarket(rawCountry)?.name : null) ?? defaultCountry;
    if (rawCountry && !findMarket(rawCountry)) add('country', rawCountry);

    const rawType = cellStr('type');
    if (rawType && !parseSimpleType(rawType)) add('type', rawType, resolvedCountry);

    const rawLighting = cellStr('lighting');
    if (rawLighting && !parseLighting(rawLighting)) add('lighting', rawLighting);

    const rawSize = cellStr('size');
    if (rawSize && !parseSizeString(rawSize)) add('size', rawSize);

    const rawRate = cellStr('monthlyRate');
    if (rawRate) {
      const parsed = parseMonthlyRate(rawRate, resolvedCountry);
      if (parsed.invalid) add('monthlyRate', rawRate, resolvedCountry);
    }

    const rawCurrency = cellStr('currency');
    if (rawCurrency) {
      const resolved = resolveCurrencyToken(rawCurrency, resolvedCountry);
      if (!resolved.currency && !resolved.ambiguousCfa) add('currency', rawCurrency, resolvedCountry);
    }

    const rawRes = cellStr('ledResolution');
    if (rawRes && !parseLedResolution(rawRes)) add('ledResolution', rawRes);

    const rawLoop = cellStr('ledLoop');
    if (rawLoop && !parseLedLoop(rawLoop)) add('ledLoop', rawLoop);
  }

  return [...entries.values()];
}

/* -------------------------------------------------------------------------- */
/*                                 Compiler                                   */
/* -------------------------------------------------------------------------- */

export interface CompileSimpleImportInput {
  sourceFormat: 'xlsx' | 'xls' | 'csv';
  isKnownSimpleTemplate: boolean;
  sheets: RawSpreadsheetSheet[];
  selectedSheet: string;
  headerRow: number;
  columnMap: SimpleColumnMap;
  defaults: {
    country: string | null;
    unit: 'm' | 'ft' | null;
    currency: string | null;
    confirmed: boolean;
  };
  rowEdits: Record<string, Record<string, unknown>>;
  aiNote: string | null;
  aiValueMap: Record<string, AiNormalizedValue>;
  existingOrgCodes: Set<string>;
  today?: string;
}

interface IntermediateRow {
  rowNumber: number;
  code: string;
  autoGeneratedCode: boolean;
  name: string;
  typeDisplay: string;
  format: string | null;
  siteType: string | null;
  country: string;
  countryValid: boolean;
  city: string;
  address: string;
  gpsDisplay: string;
  latitude: number | null;
  longitude: number | null;
  swappedGpsSuggestion: { latitude: number; longitude: number } | null;
  width: number | null;
  height: number | null;
  unit: 'm' | 'ft' | '';
  facesParsed: ReturnType<typeof parseFacesValue>;
  lighting: string;
  monthlyRate: number | null;
  currency: string;
  notes: string;
  ledResolutionDisplay: string;
  pixelWidth?: number;
  pixelHeight?: number;
  ledLoopDisplay: string;
  spotLengthSeconds?: number;
  loopLengthSeconds?: number;
  spotsPerLoop?: number;
  issues: SimpleReviewIssue[];
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonicalize(v)]),
    );
  }
  return value;
}

export function compileSimpleImport(input: CompileSimpleImportInput): ParsedImport {
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const sheet =
    input.sheets.find((s) => s.name === input.selectedSheet) ??
    input.sheets[0] ?? { name: 'Sheet1', rows: [] };
  const rawHeaders = extractRawHeaders(sheet, input.headerRow);
  const dataRows = sheet.rows.filter((r) => r.rowNumber > input.headerRow);

  let usedDefaultCountry = false;
  let usedDefaultUnit = false;
  let usedDefaultCurrency = false;

  const lookupAi = (field: UnrecognizedValueEntry['field'], raw: string): AiNormalizedValue | undefined => {
    if (!raw.trim()) return undefined;
    return input.aiValueMap[`${field}:${raw.trim().toLowerCase()}`];
  };

  const intermediate: IntermediateRow[] = [];
  const primaryRowByExplicitCode = new Map<string, IntermediateRow>();

  for (const row of dataRows) {
    const edit = input.rowEdits[String(row.rowNumber)] ?? {};
    const hasEdit = (key: string) => Object.prototype.hasOwnProperty.call(edit, key);
    const readCell = (field: SimpleImportField): string | number | boolean | null => {
      if (hasEdit(field)) {
        const v = edit[field];
        if (v === null || v === undefined || v === '') return null;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
        return String(v);
      }
      const idx = input.columnMap[field];
      if (idx === null || idx === undefined) return null;
      return row.values[idx] ?? null;
    };
    const readStr = (field: SimpleImportField): string => {
      const v = readCell(field);
      return v === null ? '' : String(v).trim();
    };

    // Peek explicit Site Code so repeated rows for the same billboard inherit blank site-level fields.
    const peekRawCode = readStr('code');
    const peekNormalized = peekRawCode
      ? normalizeImportKey(
          /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(peekRawCode)
            ? peekRawCode
            : peekRawCode.replace(/[\s/]+/g, '-').replace(/^-+|-+$/g, ''),
        )
      : '';
    const inheritedPrimary = peekNormalized ? primaryRowByExplicitCode.get(peekNormalized) : undefined;

    const rowIssues: SimpleReviewIssue[] = [];
    const addRowIssue = (
      field: string,
      code: string,
      message: string,
      severity: 'error' | 'warning' = 'error',
    ) => {
      rowIssues.push({ field, severity, code, message });
    };

    // Name
    const name = readStr('name') || (!hasEdit('name') ? (inheritedPrimary?.name ?? '') : '');
    if (!name) addRowIssue('name', 'required', 'Enter a billboard name.');
    else if (name.length > 160) addRowIssue('name', 'length', 'Site name must be at most 160 characters.');

    // Country
    const rawCountry =
      readStr('country') || (!hasEdit('country') ? (inheritedPrimary?.country ?? '') : '');
    let country = '';
    let countryValid = false;
    if (rawCountry) {
      const market = findMarket(rawCountry) ?? findMarket(lookupAi('country', rawCountry)?.country);
      if (market) {
        country = market.name;
        countryValid = true;
      } else {
        country = rawCountry;
        addRowIssue(
          'country',
          'country',
          'Choose one of the five supported markets: Nigeria, Ghana, Cameroon, Benin, or Côte d’Ivoire.',
        );
      }
    } else if (input.defaults.country) {
      const market = findMarket(input.defaults.country);
      if (market) {
        country = market.name;
        countryValid = true;
        usedDefaultCountry = true;
      } else {
        addRowIssue('country', 'country', 'Choose a supported country or confirm a file-wide default country.');
      }
    } else {
      addRowIssue('country', 'required', 'Enter the country (or confirm a file-wide default country).');
    }

    // City & Address & Notes
    const city = readStr('city') || (!hasEdit('city') ? (inheritedPrimary?.city ?? '') : '');
    if (!city) addRowIssue('city', 'required', 'Enter the city.');
    const address =
      readStr('address') || (!hasEdit('address') ? (inheritedPrimary?.address ?? '') : '');
    const notes = readStr('notes');

    // Type -> (format, siteType)
    const rawType =
      readStr('type') || (!hasEdit('type') ? (inheritedPrimary?.typeDisplay ?? '') : '');
    let format: string | null = null;
    let siteType: string | null = null;
    let typeDisplay = rawType;
    if (!rawType) {
      addRowIssue('type', 'required', 'Choose a billboard type (e.g. Billboard, Unipole, LED Screen).');
    } else {
      const parsed = parseSimpleType(rawType);
      if (parsed) {
        format = parsed.format;
        siteType = parsed.siteType;
        typeDisplay = parsed.label;
      } else {
        const aiType = lookupAi('type', rawType)?.type;
        if (aiType?.format) {
          format = aiType.format;
          siteType = aiType.siteType ?? 'billboard';
          typeDisplay = aiType.label ?? rawType;
        } else {
          addRowIssue(
            'type',
            'type',
            'Unrecognized billboard type. Choose Billboard, Unipole, Gantry, LED Screen, LED Unipole, Wall Wrap, Spectacular, Tri-vision, Street Furniture, or Transit.',
          );
        }
      }
    }

    // GPS (separate lat/lng OR combined gps)
    let latitude: number | null = null;
    let longitude: number | null = null;
    let gpsDisplay = '';
    let swappedGpsSuggestion: { latitude: number; longitude: number } | null = null;

    const hasExplicitLatLngEdit =
      (hasEdit('latitude') && edit.latitude !== '' && edit.latitude !== null) ||
      (hasEdit('longitude') && edit.longitude !== '' && edit.longitude !== null);
    const rawGps = readStr('gps');
    const rawLat = readCell('latitude');
    const rawLng = readCell('longitude');

    if (hasExplicitLatLngEdit || (!rawGps && (rawLat !== null || rawLng !== null))) {
      const lat = parseLocaleNumber(rawLat);
      const lng = parseLocaleNumber(rawLng);
      gpsDisplay = [rawLat ?? '', rawLng ?? ''].filter((v) => v !== '').join(', ');
      if (lat === null || lng === null) {
        addRowIssue('gps', 'invalid_gps', 'Enter both numeric latitude and longitude.');
      } else {
        latitude = lat;
        longitude = lng;
        gpsDisplay = `${lat}, ${lng}`;
      }
    } else if (rawGps) {
      gpsDisplay = rawGps;
      const parsedGps = parseGpsString(rawGps);
      if (parsedGps.ok) {
        latitude = parsedGps.latitude;
        longitude = parsedGps.longitude;
        gpsDisplay = `${latitude}, ${longitude}`;
      } else {
        addRowIssue('gps', parsedGps.code, parsedGps.message);
      }
    } else if (
      inheritedPrimary &&
      inheritedPrimary.latitude !== null &&
      inheritedPrimary.longitude !== null &&
      !hasEdit('gps') &&
      !hasEdit('latitude') &&
      !hasEdit('longitude')
    ) {
      latitude = inheritedPrimary.latitude;
      longitude = inheritedPrimary.longitude;
      gpsDisplay = inheritedPrimary.gpsDisplay;
    } else {
      addRowIssue('gps', 'required', 'Enter GPS coordinates (lat, lng) or a full Google Maps URL.');
    }

    if (latitude !== null && longitude !== null) {
      const problems = plausibilityProblems({
        latitude,
        longitude,
        country: countryValid ? country : undefined,
      });
      if (problems.length > 0) {
        const swappedProblems = plausibilityProblems({
          latitude: longitude,
          longitude: latitude,
          country: countryValid ? country : undefined,
        });
        if (swappedProblems.length === 0) {
          swappedGpsSuggestion = { latitude: longitude, longitude: latitude };
          addRowIssue(
            'gps',
            'swapped_coordinates',
            `Coordinates appear swapped (longitude, latitude). Swap to ${longitude}, ${latitude} to place the pin in ${country || 'this market'}.`,
          );
        } else {
          for (const p of problems) addRowIssue('gps', 'plausibility', p);
        }
      }
    }

    // Dimensions (width + height + unit OR combined size)
    let width = parseLocaleNumber(readCell('width'));
    let height = parseLocaleNumber(readCell('height'));
    let unit: 'm' | 'ft' | '' = '';
    const rawUnit = readStr('unit');
    if (rawUnit) {
      const parsedU = parseUnit(rawUnit);
      if (parsedU) unit = parsedU;
      else addRowIssue('unit', 'unit', 'Use m (metres) or ft (feet) for dimension units.');
    }

    const rawSize = readStr('size');
    if ((width === null || height === null || !unit) && rawSize) {
      const parsedSize = parseSizeString(rawSize) ?? lookupAi('size', rawSize)?.size ?? null;
      if (parsedSize) {
        if (width === null && parsedSize.width != null) width = parsedSize.width;
        if (height === null && parsedSize.height != null) height = parsedSize.height;
        if (!unit && parsedSize.unit) unit = parsedSize.unit;
      } else if (width === null || height === null) {
        addRowIssue('width', 'dimensions', 'Could not parse size. Enter width and height (e.g. 12 x 4 m).');
      }
    }

    if (inheritedPrimary) {
      if (width === null && !hasEdit('width') && !hasEdit('size')) width = inheritedPrimary.width;
      if (height === null && !hasEdit('height') && !hasEdit('size')) height = inheritedPrimary.height;
      if (!unit && !rawUnit && !hasEdit('unit') && !hasEdit('size')) unit = inheritedPrimary.unit;
    }

    if (!unit && !rawUnit && input.defaults.unit) {
      unit = input.defaults.unit;
      usedDefaultUnit = true;
    }

    if (width === null || width <= 0) {
      addRowIssue('width', 'dimensions', 'Enter a positive billboard width.');
    }
    if (height === null || height <= 0) {
      addRowIssue('height', 'dimensions', 'Enter a positive billboard height.');
    }
    if (width !== null && height !== null && width > 0 && height > 0) {
      for (const p of importDimensionProblems({ width, height })) {
        addRowIssue(p.startsWith('height') ? 'height' : 'width', 'dimensions', p);
      }
    }
    if (!unit && !rawUnit) {
      addRowIssue(
        'unit',
        'missing_unit',
        'Specify m or ft for dimensions (or confirm a file-wide default unit).',
      );
    } else if (unit === 'm' && width !== null && width > 30) {
      addRowIssue(
        'width',
        'large_metric_width',
        'Width is over 30 m — confirm whether dimensions should be in feet (ft) instead of metres (m).',
        'warning',
      );
    }

    // Faces
    const rawFaces = readCell('faces');
    const facesParsed = parseFacesValue(rawFaces);
    if (facesParsed.mode === 'error') {
      addRowIssue('faces', facesParsed.code, facesParsed.message);
    }

    // Lighting
    const rawLighting = readStr('lighting');
    let lighting = format === 'digital_led' ? 'led' : 'none';
    if (rawLighting && !/^[-—–]+$|^n\/?a$/i.test(rawLighting)) {
      const parsedLight = parseLighting(rawLighting) ?? lookupAi('lighting', rawLighting)?.lighting ?? null;
      if (parsedLight) lighting = parsedLight;
      else {
        addRowIssue(
          'lighting',
          'lighting',
          `Unrecognized lighting "${rawLighting}" — defaulted to ${lighting === 'led' ? 'LED' : 'None'}.`,
          'warning',
        );
      }
    }

    // Monthly Rate & Currency
    const rawRate = readCell('monthlyRate');
    let parsedRate = parseMonthlyRate(rawRate, countryValid ? country : null);
    if (parsedRate.invalid && typeof rawRate === 'string') {
      const aiRate = lookupAi('monthlyRate', rawRate)?.monthlyRate;
      if (aiRate?.amount != null) {
        parsedRate = { amount: aiRate.amount, currency: aiRate.currency ?? null };
      }
    }
    const monthlyRate = parsedRate.amount;
    if (parsedRate.invalid) {
      addRowIssue('monthlyRate', 'rate', 'Enter a positive monthly rate (numbers only, e.g. 2400000).');
    }

    const rawCurrency = readStr('currency');
    let currency = '';
    let currencyAmbiguousCfa = Boolean(parsedRate.ambiguousCfa);
    if (rawCurrency) {
      const resolved = resolveCurrencyToken(rawCurrency, countryValid ? country : null);
      if (resolved.currency) {
        currency = resolved.currency;
      } else if (resolved.ambiguousCfa) {
        currency = rawCurrency;
        currencyAmbiguousCfa = true;
      } else {
        const aiCurr = lookupAi('currency', rawCurrency)?.currency;
        if (aiCurr) currency = aiCurr;
        else {
          currency = rawCurrency;
          addRowIssue('currency', 'currency', 'Choose NGN, GHS, XAF, XOF, USD, or EUR.');
        }
      }
    } else if (parsedRate.currency) {
      currency = parsedRate.currency;
    } else if (
      monthlyRate !== null &&
      inheritedPrimary &&
      (INVENTORY_CURRENCIES as readonly string[]).includes(inheritedPrimary.currency) &&
      !hasEdit('currency')
    ) {
      currency = inheritedPrimary.currency;
    } else if (monthlyRate !== null && input.defaults.currency) {
      currency = input.defaults.currency;
      usedDefaultCurrency = true;
    }

    if (currencyAmbiguousCfa && !(INVENTORY_CURRENCIES as readonly string[]).includes(currency)) {
      addRowIssue(
        'currency',
        'ambiguous_cfa',
        'FCFA/CFA must be XOF (Benin / Côte d’Ivoire) or XAF (Cameroon) — choose the exact currency.',
      );
    } else if (monthlyRate !== null && !currency) {
      addRowIssue(
        'currency',
        'missing_currency',
        'Specify a currency (NGN, GHS, XAF, XOF, USD, EUR) whenever a monthly rate is entered.',
      );
    } else if (monthlyRate === null && !parsedRate.invalid) {
      addRowIssue(
        'monthlyRate',
        'no_rate',
        'No monthly rate entered — add a current rate before publishing.',
        'warning',
      );
    }

    // Optional Digital LED specs (ignore common blank placeholders like N/A or -)
    const stripPlaceholder = (val: string) =>
      /^[-—–]+$|^n\/?a$|^none$|^nil$|^not applicable$/i.test(val) ? '' : val;
    const rawLedRes = stripPlaceholder(readStr('ledResolution'));
    const rawLedLoop = stripPlaceholder(readStr('ledLoop'));
    let pixelWidth: number | undefined;
    let pixelHeight: number | undefined;
    let spotLengthSeconds: number | undefined;
    let loopLengthSeconds: number | undefined;
    let spotsPerLoop: number | undefined;

    if (format && format !== 'digital_led' && (rawLedRes || rawLedLoop)) {
      addRowIssue(
        rawLedRes ? 'ledResolution' : 'ledLoop',
        'digital_only',
        'Clear LED screen resolution and spot/loop values on non-digital billboards.',
      );
    } else {
      if (rawLedRes) {
        const parsedRes = parseLedResolution(rawLedRes) ?? lookupAi('ledResolution', rawLedRes)?.ledResolution;
        if (parsedRes?.pixelWidth && parsedRes?.pixelHeight) {
          pixelWidth = parsedRes.pixelWidth;
          pixelHeight = parsedRes.pixelHeight;
        } else {
          addRowIssue(
            'ledResolution',
            'led_resolution',
            'Enter pixel width × height, e.g. 1920 x 1080.',
          );
        }
      }
      if (rawLedLoop) {
        const parsedLoop = parseLedLoop(rawLedLoop);
        if (parsedLoop) {
          spotLengthSeconds = parsedLoop.spotLengthSeconds;
          loopLengthSeconds = parsedLoop.loopLengthSeconds;
          spotsPerLoop = parsedLoop.spotsPerLoop;
        } else {
          const aiLoop = lookupAi('ledLoop', rawLedLoop)?.ledLoop;
          if (
            aiLoop?.spotLengthSeconds != null &&
            aiLoop?.loopLengthSeconds != null &&
            aiLoop?.spotsPerLoop != null
          ) {
            spotLengthSeconds = aiLoop.spotLengthSeconds;
            loopLengthSeconds = aiLoop.loopLengthSeconds;
            spotsPerLoop = aiLoop.spotsPerLoop;
          } else {
            addRowIssue(
              'ledLoop',
              'led_loop',
              'Enter spot length, loop length, and spots per loop (e.g. 10s / 60s / 6 spots).',
            );
          }
        }
      }
      if (
        pixelWidth !== undefined ||
        pixelHeight !== undefined ||
        spotLengthSeconds !== undefined ||
        loopLengthSeconds !== undefined ||
        spotsPerLoop !== undefined
      ) {
        const tempFace = plainToInstance(CreateFaceDto, {
          faceLabel: 'Face A',
          width: width ?? 1,
          height: height ?? 1,
          units: unit || 'm',
          pixelWidth,
          pixelHeight,
          spotLengthSeconds,
          loopLengthSeconds,
          spotsPerLoop,
        });
        for (const p of importDigitalProblems(tempFace)) {
          addRowIssue(p.includes('pixel') ? 'ledResolution' : 'ledLoop', 'digital_specs', p);
        }
      }
      if (
        format === 'digital_led' &&
        (pixelWidth === undefined ||
          pixelHeight === undefined ||
          spotLengthSeconds === undefined ||
          loopLengthSeconds === undefined ||
          spotsPerLoop === undefined)
      ) {
        addRowIssue(
          'ledResolution',
          'incomplete_digital',
          'Add LED screen resolution and spot/loop details before publishing.',
          'warning',
        );
      }
    }

    // Site Code (or deterministic auto-generated code)
    const rawCodeInput = readStr('code');
    let code = rawCodeInput;
    let autoGeneratedCode = false;
    if (!code) {
      code = generateDeterministicCode(city, name, latitude, longitude);
      autoGeneratedCode = true;
    } else {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(code)) {
        const sanitized = code.replace(/[\s/]+/g, '-').replace(/^-+|-+$/g, '');
        if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(sanitized) && sanitized.length <= 64) {
          code = sanitized;
        }
      }
      if (code.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(code)) {
        addRowIssue(
          'code',
          'code',
          'Use 1–64 letters, numbers, dots, underscores, or hyphens; start with a letter or number.',
        );
      }
    }

    const builtRow: IntermediateRow = {
      rowNumber: row.rowNumber,
      code,
      autoGeneratedCode,
      name,
      typeDisplay,
      format,
      siteType,
      country,
      countryValid,
      city,
      address,
      gpsDisplay,
      latitude,
      longitude,
      swappedGpsSuggestion,
      width,
      height,
      unit,
      facesParsed,
      lighting,
      monthlyRate,
      currency,
      notes,
      ledResolutionDisplay:
        pixelWidth && pixelHeight ? `${pixelWidth} x ${pixelHeight}` : rawLedRes,
      pixelWidth,
      pixelHeight,
      ledLoopDisplay:
        spotLengthSeconds && loopLengthSeconds && spotsPerLoop
          ? `${spotLengthSeconds}s / ${loopLengthSeconds}s / ${spotsPerLoop} spots`
          : rawLedLoop,
      spotLengthSeconds,
      loopLengthSeconds,
      spotsPerLoop,
      issues: rowIssues,
    };
    intermediate.push(builtRow);
    if (!autoGeneratedCode && code && !primaryRowByExplicitCode.has(normalizeImportKey(code))) {
      primaryRowByExplicitCode.set(normalizeImportKey(code), builtRow);
    }
  }

  // Disambiguate colliding auto-generated codes (blank codes on identical rows).
  const autoSeen = new Map<string, number>();
  for (const r of intermediate) {
    if (!r.autoGeneratedCode) continue;
    const key = normalizeImportKey(r.code);
    const prev = autoSeen.get(key) ?? 0;
    autoSeen.set(key, prev + 1);
    if (prev > 0) {
      r.code = `${r.code}-${prev + 1}`;
    }
  }

  // Group rows by normalized code (repeated explicit Site Code = multiple faces on 1 site).
  const groups = new Map<string, IntermediateRow[]>();
  const groupOrder: string[] = [];
  for (const r of intermediate) {
    const key = normalizeImportKey(r.code);
    const list = groups.get(key);
    if (list) list.push(r);
    else {
      groups.set(key, [r]);
      groupOrder.push(key);
    }
  }

  const issues: ImportIssue[] = [];
  const pushJobIssue = (
    sheetName: ImportIssue['sheet'],
    rowNumber: number,
    field: string,
    code: string,
    message: string,
    severity: 'error' | 'warning' = 'error',
  ) => {
    if (issues.length >= IMPORT_MAX_ISSUES) {
      if (severity === 'warning') return;
      // Always allow errors to surface up to a hard cap so errors aren't hidden by warnings.
      const warnIdx = issues.findIndex((i) => i.severity === 'warning');
      if (warnIdx >= 0) issues.splice(warnIdx, 1);
      else return;
    }
    issues.push({ sheet: sheetName, row: rowNumber, field, severity, code, message });
  };

  const sites: ImportSite[] = [];
  const reviewRowByNumber = new Map<number, SimpleReviewRow>();

  for (const key of groupOrder) {
    const rows = groups.get(key)!;
    const primary = rows[0];
    const isExisting = Boolean(primary.code) && input.existingOrgCodes.has(key);

    if (isExisting) {
      for (const r of rows) {
        reviewRowByNumber.set(r.rowNumber, {
          rowNumber: r.rowNumber,
          status: 'skipped',
          skipReason: SKIPPED_EXISTING_REASON,
          autoGeneratedCode: r.autoGeneratedCode,
          code: r.code,
          name: r.name,
          type: r.typeDisplay,
          format: r.format,
          siteType: r.siteType,
          country: r.country,
          city: r.city,
          address: r.address,
          gps: r.gpsDisplay,
          latitude: r.latitude,
          longitude: r.longitude,
          swappedGpsSuggestion: null,
          width: r.width,
          height: r.height,
          unit: r.unit,
          faces: r.facesParsed.display,
          faceCount: r.facesParsed.mode === 'count' ? r.facesParsed.count : 1,
          lighting: r.lighting,
          monthlyRate: r.monthlyRate,
          currency: r.currency,
          notes: r.notes,
          ledResolution: r.ledResolutionDisplay,
          ledLoop: r.ledLoopDisplay,
          issues: [],
        });
      }
      continue;
    }

    const faces: ImportSite['faces'] = [];
    const rates: ImportSite['rates'] = [];
    const usedFaceLabels = new Map<string, number[]>();

    if (rows.length === 1) {
      const r = primary;
      const labels =
        r.facesParsed.mode === 'label'
          ? [r.facesParsed.label]
          : ['Face A', 'Face B', 'Face C', 'Face D'].slice(
              0,
              r.facesParsed.mode === 'count' ? r.facesParsed.count : 1,
            );
      for (const label of labels) {
        const w = r.width ?? 0;
        const h = r.height ?? 0;
        const faceDto = plainToInstance(CreateFaceDto, {
          faceLabel: label,
          width: w,
          height: h,
          area: w > 0 && h > 0 ? w * h : undefined,
          units: r.unit || 'm',
          bookable: true,
          ...(r.pixelWidth !== undefined ? { pixelWidth: r.pixelWidth } : {}),
          ...(r.pixelHeight !== undefined ? { pixelHeight: r.pixelHeight } : {}),
          ...(r.spotLengthSeconds !== undefined ? { spotLengthSeconds: r.spotLengthSeconds } : {}),
          ...(r.loopLengthSeconds !== undefined ? { loopLengthSeconds: r.loopLengthSeconds } : {}),
          ...(r.spotsPerLoop !== undefined ? { spotsPerLoop: r.spotsPerLoop } : {}),
        });
        faces.push({ row: r.rowNumber, dto: faceDto });
      }
      if (
        r.monthlyRate !== null &&
        r.monthlyRate > 0 &&
        (INVENTORY_CURRENCIES as readonly string[]).includes(r.currency)
      ) {
        const rateDto = plainToInstance(CreateRateCardDto, {
          currency: r.currency,
          rates: { perMonth: r.monthlyRate },
          effectiveFrom: today,
        });
        rates.push({ row: r.rowNumber, dto: rateDto });
      }
    } else {
      // Multiple rows sharing the same explicit Site Code -> distinct faces on one site.
      const defaultLetters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      let nextAutoFace = 0;
      const anyContinuationHasRate = rows.slice(1).some((r) => r.monthlyRate !== null);

      for (const r of rows) {
        const label =
          r.facesParsed.mode === 'label'
            ? r.facesParsed.label
            : nextAutoFace < defaultLetters.length
              ? `Face ${defaultLetters[nextAutoFace++]}`
              : `Face ${++nextAutoFace}`;
        const normLabel = normalizeImportKey(label);
        usedFaceLabels.set(normLabel, [...(usedFaceLabels.get(normLabel) ?? []), r.rowNumber]);

        const w = r.width ?? primary.width ?? 0;
        const h = r.height ?? primary.height ?? 0;
        const u = r.unit || primary.unit || 'm';
        const faceDto = plainToInstance(CreateFaceDto, {
          faceLabel: label,
          width: w,
          height: h,
          area: w > 0 && h > 0 ? w * h : undefined,
          units: u,
          bookable: true,
          ...(r.pixelWidth !== undefined ? { pixelWidth: r.pixelWidth } : {}),
          ...(r.pixelHeight !== undefined ? { pixelHeight: r.pixelHeight } : {}),
          ...(r.spotLengthSeconds !== undefined ? { spotLengthSeconds: r.spotLengthSeconds } : {}),
          ...(r.loopLengthSeconds !== undefined ? { loopLengthSeconds: r.loopLengthSeconds } : {}),
          ...(r.spotsPerLoop !== undefined ? { spotsPerLoop: r.spotsPerLoop } : {}),
        });
        faces.push({ row: r.rowNumber, dto: faceDto });

        if (
          r.monthlyRate !== null &&
          r.monthlyRate > 0 &&
          (INVENTORY_CURRENCIES as readonly string[]).includes(r.currency)
        ) {
          const rateDto = plainToInstance(CreateRateCardDto, {
            currency: r.currency,
            rates: { perMonth: r.monthlyRate },
            effectiveFrom: today,
          });
          rates.push({
            row: r.rowNumber,
            ...(anyContinuationHasRate ? { faceLabel: label } : {}),
            dto: rateDto,
          });
        }
      }

      for (const dupRows of usedFaceLabels.values()) {
        if (dupRows.length > 1) {
          for (const rowNum of dupRows) {
            const target = rows.find((x) => x.rowNumber === rowNum);
            target?.issues.push({
              field: 'faces',
              severity: 'error',
              code: 'duplicate_face',
              message: 'Duplicate face label on repeated site code. Give each face a distinct label.',
            });
          }
        }
      }
    }

    const siteDto = plainToInstance(CreateSiteDto, {
      code: primary.code,
      name: primary.name,
      format: primary.format ?? '',
      type: primary.siteType ?? 'billboard',
      latitude: primary.latitude ?? undefined,
      longitude: primary.longitude ?? undefined,
      address: primary.address || undefined,
      city: primary.city,
      country: primary.country,
      width: primary.width ?? undefined,
      height: primary.height ?? undefined,
      units: primary.unit || undefined,
      illuminationType: primary.lighting || 'none',
      description: primary.notes || undefined,
    });

    // Belt-and-suspenders DTO validation if no row-level error already flagged a field.
    const primaryHasErrors = primary.issues.some((i) => i.severity === 'error');
    if (!primaryHasErrors) {
      const dtoErrors = validateSync(siteDto, {
        forbidUnknownValues: true,
        validationError: { target: false, value: false },
      });
      const walk = (errs: ValidationError[], prefix = '') => {
        for (const e of errs) {
          const f = prefix + e.property;
          if (e.constraints) {
            primary.issues.push({
              field: f,
              severity: 'error',
              code: 'validation',
              message: Object.values(e.constraints).join('; '),
            });
          }
          if (e.children?.length) walk(e.children, f + '.');
        }
      };
      walk(dtoErrors);
    }

    for (const r of rows) {
      for (const iss of r.issues) {
        pushJobIssue('Sites', r.rowNumber, iss.field, iss.code, iss.message, iss.severity);
      }
      const hasError = r.issues.some((i) => i.severity === 'error');
      reviewRowByNumber.set(r.rowNumber, {
        rowNumber: r.rowNumber,
        status: hasError ? 'needs_attention' : 'ready',
        skipReason: null,
        autoGeneratedCode: r.autoGeneratedCode,
        code: r.code,
        name: r.name,
        type: r.typeDisplay,
        format: r.format,
        siteType: r.siteType,
        country: r.country,
        city: r.city,
        address: r.address,
        gps: r.gpsDisplay,
        latitude: r.latitude,
        longitude: r.longitude,
        swappedGpsSuggestion: r.swappedGpsSuggestion,
        width: r.width,
        height: r.height,
        unit: r.unit,
        faces: r.facesParsed.display,
        faceCount: r.facesParsed.mode === 'count' ? r.facesParsed.count : 1,
        lighting: r.lighting,
        monthlyRate: r.monthlyRate,
        currency: r.currency,
        notes: r.notes,
        ledResolution: r.ledResolutionDisplay,
        ledLoop: r.ledLoopDisplay,
        issues: r.issues,
      });
    }

    sites.push({
      row: primary.rowNumber,
      code: primary.code,
      site: siteDto,
      faces,
      rates,
      media: [],
    });
  }

  const reviewRows = intermediate.map((r) => reviewRowByNumber.get(r.rowNumber)!);

  if (reviewRows.length === 0) {
    pushJobIssue(
      'Workbook',
      0,
      '',
      'empty',
      'Add at least one billboard row before uploading.',
      'error',
    );
  }
  if (sites.length > IMPORT_MAX_SITES) {
    pushJobIssue(
      'Workbook',
      0,
      '',
      'max_sites',
      `Upload at most ${IMPORT_MAX_SITES} billboards per file. Split larger sheets into smaller files.`,
      'error',
    );
  }

  const needsConfirmation = usedDefaultCountry || usedDefaultUnit || usedDefaultCurrency;
  const detectedDefaults: SimpleDetectedDefaults = {
    country: input.defaults.country,
    unit: input.defaults.unit,
    currency: input.defaults.currency,
    needsConfirmation,
    confirmed: Boolean(input.defaults.confirmed),
  };

  const review: SimpleImportReview = {
    aiNote: input.aiNote,
    sheets: input.sheets.map((s) => s.name),
    selectedSheet: sheet.name,
    headerRow: input.headerRow,
    rawHeaders,
    columnMap: input.columnMap,
    detectedDefaults,
    rows: reviewRows,
  };

  const simpleState: SimpleStoredState = {
    sourceFormat: input.sourceFormat,
    isKnownSimpleTemplate: input.isKnownSimpleTemplate,
    sheets: input.sheets,
    selectedSheet: sheet.name,
    headerRow: input.headerRow,
    columnMap: input.columnMap,
    defaults: {
      country: input.defaults.country,
      unit: input.defaults.unit,
      currency: input.defaults.currency,
      confirmed: Boolean(input.defaults.confirmed),
    },
    rowEdits: input.rowEdits,
    aiNote: input.aiNote,
    aiValueMap: input.aiValueMap,
    review,
  };

  const facts = sites
    .map(({ code, site, faces, rates }) => ({
      code,
      site,
      faces: faces
        .map((f) => f.dto)
        .sort((a, b) => String(a.faceLabel).localeCompare(String(b.faceLabel))),
      rates: rates
        .map(({ faceLabel, dto }) => ({ faceLabel, dto }))
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    }))
    .sort((a, b) => a.code.localeCompare(b.code));

  const contentHash = createHash('sha256')
    .update(
      JSON.stringify(
        canonicalize({
          version: SIMPLE_IMPORT_CONTRACT_VERSION,
          selectedSheet: sheet.name,
          headerRow: input.headerRow,
          columnMap: input.columnMap,
          detectedDefaults,
          rowEdits: input.rowEdits,
          facts,
          issues,
          skipped: reviewRows.filter((r) => r.status === 'skipped').map((r) => r.code),
        }),
      ),
    )
    .digest('hex');

  return {
    version: SIMPLE_IMPORT_CONTRACT_VERSION,
    sites,
    issues,
    contentHash,
    simple: simpleState,
  };
}
