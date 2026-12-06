import type {
  CustomPoiPin,
  PoiCategoryMeta,
  PoiStrategyRequest,
  PoiStrategyResponse,
  RealtimeToolCallRequest,
  RealtimeToolCallResponse,
  RealtimeUsageReportRequest,
  RealtimeVoiceSessionRequest,
  RealtimeVoiceSessionResponse,
} from '@abonten/contracts/poi-strategy';
import { apiFetch, apiJson, ApiError } from './api';

export interface PoiCategoriesResponse {
  country: string;
  countryCode: string;
  importVersion: string | null;
  categories: PoiCategoryMeta[];
}

export interface PlanningAgentStatusResponse {
  available: boolean;
  model: string | null;
  realtimeAvailable: boolean;
  realtimeModel: string | null;
  realtimeMaxSessionSeconds: number | null;
}

export async function fetchPoiCategories(
  orgId: string,
  country: string,
  city?: string,
  signal?: AbortSignal,
): Promise<PoiCategoriesResponse> {
  const params = new URLSearchParams();
  if (country) params.set('country', country);
  if (city) params.set('city', city);
  return apiJson<PoiCategoriesResponse>(
    `/api/planning/v1/strategy/categories?${params.toString()}`,
    {
      headers: { 'X-Org-Id': orgId },
      signal,
    },
  );
}

export async function evaluatePoiStrategy(
  orgId: string,
  payload: PoiStrategyRequest,
  signal?: AbortSignal,
): Promise<PoiStrategyResponse> {
  return apiJson<PoiStrategyResponse>('/api/planning/v1/strategy/evaluate', {
    method: 'POST',
    headers: { 'X-Org-Id': orgId, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 30_000,
  });
}

export async function downloadStrategyExport(
  orgId: string,
  payload: PoiStrategyRequest,
  format: 'pdf' | 'csv',
): Promise<void> {
  const response = await apiFetch(`/api/planning/v1/strategy/export.${format}`, {
    method: 'POST',
    headers: { 'X-Org-Id': orgId, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 30_000,
  });
  if (!response.ok) {
    let message = `Could not export strategy ${format.toUpperCase()}.`;
    try {
      const err = (await response.json()) as { message?: string };
      if (typeof err.message === 'string') message = err.message;
    } catch {
      // ignore non-JSON body
    }
    throw new ApiError(message, response.status);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `abonten-poi-strategy-${(payload.city || payload.country || 'weca')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function fetchAgentStatus(
  orgId: string,
  signal?: AbortSignal,
): Promise<PlanningAgentStatusResponse> {
  return apiJson<PlanningAgentStatusResponse>('/api/planning/v1/agent/status', {
    headers: { 'X-Org-Id': orgId },
    signal,
  });
}

export async function createRealtimeSession(
  orgId: string,
  payload: RealtimeVoiceSessionRequest,
  signal?: AbortSignal,
): Promise<RealtimeVoiceSessionResponse> {
  return apiJson<RealtimeVoiceSessionResponse>('/api/planning/v1/agent/realtime-session', {
    method: 'POST',
    headers: { 'X-Org-Id': orgId, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 25_000,
  });
}

export async function endRealtimeSession(orgId: string, sessionId: string): Promise<void> {
  await apiFetch(`/api/planning/v1/agent/realtime-session/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    headers: { 'X-Org-Id': orgId },
    timeoutMs: 8_000,
  }).catch(() => undefined);
}

export async function executeRealtimeTool(
  orgId: string,
  payload: RealtimeToolCallRequest,
  signal?: AbortSignal,
): Promise<RealtimeToolCallResponse> {
  return apiJson<RealtimeToolCallResponse>('/api/planning/v1/agent/realtime-tool', {
    method: 'POST',
    headers: { 'X-Org-Id': orgId, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 30_000,
  });
}

export async function reportRealtimeUsage(
  orgId: string,
  payload: RealtimeUsageReportRequest,
): Promise<void> {
  await apiFetch('/api/planning/v1/agent/realtime-usage', {
    method: 'POST',
    headers: { 'X-Org-Id': orgId, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 10_000,
  }).catch(() => undefined);
}

/**
 * Parse a tenant-uploaded CSV of custom store / branch coordinates.
 * Accepts headered (`name,latitude,longitude` / `store,lat,lng`) or headerless 3-column CSVs.
 * Enforces the 200-pin ceiling cleanly on the client before upload.
 */
export function parseCustomPoiCsv(csvText: string): {
  pins: CustomPoiPin[];
  skipped: number;
  truncated: boolean;
} {
  const lines = csvText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return { pins: [], skipped: 0, truncated: false };

  const splitRow = (line: string): string[] => {
    const out: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    out.push(current.trim());
    return out;
  };

  const firstCols = splitRow(lines[0]).map((c) => c.toLowerCase());
  const latIdx = firstCols.findIndex((c) => c === 'lat' || c === 'latitude');
  const lngIdx = firstCols.findIndex((c) => c === 'lng' || c === 'lon' || c === 'longitude');
  const nameIdx = firstCols.findIndex((c) =>
    ['name', 'store', 'store_name', 'branch', 'poi', 'label'].includes(c),
  );
  const noteIdx = firstCols.findIndex((c) => ['note', 'notes', 'address', 'category'].includes(c));
  const hasHeader = latIdx >= 0 && lngIdx >= 0;

  const startRow = hasHeader ? 1 : 0;
  const pins: CustomPoiPin[] = [];
  let skipped = 0;
  let truncated = false;

  for (let i = startRow; i < lines.length; i++) {
    const cols = splitRow(lines[i]);
    const name = (hasHeader ? cols[nameIdx >= 0 ? nameIdx : 0] : cols[0])?.trim() || `Store ${i}`;
    const rawLat = (hasHeader ? cols[latIdx] : cols[1])?.trim() ?? '';
    const rawLng = (hasHeader ? cols[lngIdx] : cols[2])?.trim() ?? '';
    const note = hasHeader && noteIdx >= 0 ? cols[noteIdx]?.trim() : cols[3]?.trim();

    if (!rawLat || !rawLng) {
      skipped += 1;
      continue;
    }
    const lat = Number(rawLat);
    const lng = Number(rawLng);

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180 ||
      (lat === 0 && lng === 0)
    ) {
      skipped += 1;
      continue;
    }
    if (pins.length >= 200) {
      truncated = true;
      break;
    }
    pins.push({
      id: `csv:${pins.length + 1}`,
      name: name.slice(0, 120),
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lng.toFixed(6)),
      ...(note ? { note: note.slice(0, 120) } : {}),
    });
  }

  return { pins, skipped, truncated };
}
