'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { LayerGroup, Map as LeafletMap } from 'leaflet';
import { MapPin } from 'lucide-react';
import type { SimpleReviewRow } from '../../../lib/site-import-api';
import {
  MAPBOX_PUBLIC_TOKEN,
  SITE_MAP_TILE_OPTIONS,
  SITE_MAP_TILES_URL,
} from '../../../components/sites/mapbox-tiles';

const DEFAULT_CENTER: [number, number] = [6.5244, 3.3792];
const OSM_TILES_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_TILE_OPTIONS = {
  tileSize: 256,
  zoomOffset: 0,
  maxZoom: 19,
  crossOrigin: 'anonymous' as const,
  referrerPolicy: 'origin' as const,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
};

export type RowPinStatus = 'ready' | 'flagged' | 'skipped';

export function classifyReviewRow(row: SimpleReviewRow): RowPinStatus {
  if (row.status === 'skipped') return 'skipped';
  if (
    row.status === 'needs_attention' ||
    row.swappedGpsSuggestion ||
    row.issues.length > 0
  ) {
    return 'flagged';
  }
  return 'ready';
}

function validCoords(row: SimpleReviewRow): [number, number] | null {
  const { latitude, longitude } = row;
  if (
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  ) {
    return null;
  }
  return [latitude, longitude];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function ReviewPinMap({
  rows,
  selectedRow,
  onSelectRow,
  locale,
}: {
  rows: SimpleReviewRow[];
  selectedRow: number | null;
  onSelectRow: (rowNumber: number) => void;
  locale: 'en' | 'fr';
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const layerRef = useRef<LayerGroup | null>(null);
  const leafletRef = useRef<typeof import('leaflet') | null>(null);
  const onSelectRef = useRef(onSelectRow);
  const fittedRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    onSelectRef.current = onSelectRow;
  }, [onSelectRow]);

  const mappable = useMemo(
    () =>
      rows
        .map((row) => {
          const coords = validCoords(row);
          if (!coords) return null;
          return {
            row,
            coords,
            kind: classifyReviewRow(row),
          };
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null),
    [rows],
  );

  const readyCount = mappable.filter((m) => m.kind === 'ready').length;
  const flaggedCount = mappable.filter((m) => m.kind === 'flagged').length;

  useEffect(() => {
    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;

    void (async () => {
      try {
        const L = await import('leaflet');
        await import('leaflet/dist/leaflet.css');
        if (cancelled || !containerRef.current) return;
        leafletRef.current = L;

        const map = L.map(containerRef.current, {
          zoomControl: false,
          scrollWheelZoom: true,
        }).setView(DEFAULT_CENTER, 5);
        mapRef.current = map;

        const useMapbox = Boolean(MAPBOX_PUBLIC_TOKEN);
        const tilesUrl = useMapbox ? SITE_MAP_TILES_URL : OSM_TILES_URL;
        const tileOptions = useMapbox ? SITE_MAP_TILE_OPTIONS : OSM_TILE_OPTIONS;
        const tiles = L.tileLayer(tilesUrl, tileOptions).addTo(map);
        let loadedTile = false;
        let tileErrors = 0;
        tiles.on('tileload', () => {
          loadedTile = true;
        });
        tiles.on('tileerror', () => {
          tileErrors += 1;
          if (!cancelled && !loadedTile && tileErrors >= 4) {
            if (useMapbox) {
              tiles.setUrl(OSM_TILES_URL);
            } else {
              setFailed(true);
            }
          }
        });

        L.control.zoom({ position: 'bottomright' }).addTo(map);
        layerRef.current = L.layerGroup().addTo(map);

        resizeObserver = new ResizeObserver(() => map.invalidateSize());
        resizeObserver.observe(containerRef.current);
        setReady(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      layerRef.current?.clearLayers();
      layerRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
      leafletRef.current = null;
      fittedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!ready || !mapRef.current || !layerRef.current || !leafletRef.current) return;
    const L = leafletRef.current;
    const map = mapRef.current;
    const group = layerRef.current;

    group.clearLayers();

    for (const item of mappable) {
      const isSelected = selectedRow === item.row.rowNumber;
      const isFlagged = item.kind === 'flagged';
      const isSkipped = item.kind === 'skipped';

      const dotColor = isFlagged
        ? 'bg-warning'
        : isSkipped
          ? 'bg-muted'
          : 'bg-success';

      const ring = isSelected
        ? 'ring-4 ring-primary/50 scale-125'
        : isFlagged
          ? 'ring-4 ring-warning/30'
          : '';

      const pulse = isFlagged
        ? '<span class="absolute inset-0 rounded-full bg-warning/50 animate-ping"></span>'
        : '';

      const html = `<div class="relative flex h-5 w-5 items-center justify-center">${pulse}<span class="relative block h-4 w-4 rounded-full border-2 border-background shadow-md transition-transform ${dotColor} ${ring}"></span></div>`;

      const marker = L.marker(item.coords, {
        icon: L.divIcon({
          html,
          className: '',
          iconSize: [20, 20],
          iconAnchor: [10, 10],
        }),
        zIndexOffset: isSelected ? 1000 : isFlagged ? 500 : 100,
      });

      const title = escapeHtml(item.row.name || item.row.code || `Row ${item.row.rowNumber}`);
      const sub = escapeHtml(
        [item.row.code, item.row.city].filter(Boolean).join(' · '),
      );
      marker.bindTooltip(
        `<div class="text-xs font-semibold">${title}</div>${sub ? `<div class="text-[11px] opacity-80">${sub}</div>` : ''}`,
        { direction: 'top', offset: [0, -10] },
      );

      marker.on('click', () => {
        onSelectRef.current(item.row.rowNumber);
      });

      marker.addTo(group);
    }

    if (mappable.length > 0 && !fittedRef.current) {
      fittedRef.current = true;
      if (mappable.length === 1) {
        map.setView(mappable[0].coords, 14);
      } else {
        const bounds = L.latLngBounds(mappable.map((m) => m.coords));
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
      }
    }
  }, [ready, mappable, selectedRow]);

  useEffect(() => {
    if (!ready || !mapRef.current || selectedRow === null) return;
    const match = mappable.find((m) => m.row.rowNumber === selectedRow);
    if (!match) return;
    mapRef.current.flyTo(match.coords, Math.max(mapRef.current.getZoom(), 13), {
      duration: 0.45,
    });
  }, [ready, selectedRow, mappable]);

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface-2">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <MapPin className="h-4 w-4 text-primary" aria-hidden="true" />
          <h3 className="text-sm font-bold text-foreground">
            {t('Map check', 'Vérification carte')}
          </h3>
        </div>
        <div className="flex items-center gap-3 text-xs font-semibold">
          <span className="inline-flex items-center gap-1.5 text-success">
            <span className="h-2.5 w-2.5 rounded-full bg-success" aria-hidden="true" />
            {readyCount} {t('valid', 'valides')}
          </span>
          {flaggedCount > 0 && (
            <span className="inline-flex items-center gap-1.5 text-warning">
              <span className="h-2.5 w-2.5 rounded-full bg-warning" aria-hidden="true" />
              {flaggedCount} {t('flagged', 'à vérifier')}
            </span>
          )}
        </div>
      </div>

      <div className="relative h-80 w-full lg:h-[540px]">
        <div
          ref={containerRef}
          className="absolute inset-0 z-0"
          role="region"
          aria-label={t('Billboard coordinate check map', 'Carte de vérification des coordonnées')}
        />
        {(!ready || failed) && (
          <div className="absolute inset-0 z-10 grid place-items-center bg-surface-2 px-6 text-center">
            <div>
              <MapPin className="mx-auto h-6 w-6 text-muted" aria-hidden="true" />
              <p className="mt-2 text-sm font-semibold text-foreground">
                {failed
                  ? t('Map tiles could not load.', 'Impossible de charger la carte.')
                  : t('Loading map…', 'Chargement de la carte…')}
              </p>
            </div>
          </div>
        )}
        {ready && !failed && mappable.length === 0 && (
          <div className="pointer-events-none absolute inset-x-4 top-4 z-[400] rounded-lg border border-border bg-background/95 px-3 py-2 text-xs text-muted shadow-sm">
            {t(
              'No valid GPS coordinates yet. Add coordinates in the table to preview pins.',
              'Aucune coordonnée GPS valide pour le moment. Ajoutez des coordonnées dans le tableau pour voir les repères.',
            )}
          </div>
        )}
      </div>
    </div>
  );
}
