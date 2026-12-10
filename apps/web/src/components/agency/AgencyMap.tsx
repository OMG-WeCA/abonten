'use client';

import { useEffect, useRef, useState } from 'react';
import type { LayerGroup, Map as LeafletMap, Marker, TileLayer } from 'leaflet';
import { Compass, LocateFixed, MapPin, Minus, Plus, RotateCw } from 'lucide-react';
import type {
  MapLayerVisibility,
  MapPinnedPlace,
  StrategyPoiFeature,
} from '@abonten/contracts/poi-strategy';
import { displayNumber } from '../../lib/locale-format';
import { straightLineDistanceKm } from '../../lib/agency-planning';
import {
  LOCAL_REVIEW_OSM_MAP,
  SITE_MAP_ENABLED,
  SITE_MAP_TILES_URL,
  SITE_MAP_TILE_OPTIONS,
} from '../sites/mapbox-tiles';
import { aggregateDirectionalFlows, type FlowPoint } from './traffic-flow-aggregation';
import './agency-map.css';

export interface AgencyMapSite {
  id: string;
  name: string;
  format?: string;
  isDemo?: boolean;
  isResearchReference?: boolean;
  latitude: number;
  longitude: number;
}

export interface AgencyMapViewport {
  centerLat: number;
  centerLng: number;
  zoom: number;
  north: number;
  south: number;
  east: number;
  west: number;
  visibleBoardCount: number;
}

export interface AgencyMapProps {
  sites: AgencyMapSite[];
  selectedId: string | null;
  shortlistIds: string[];
  recommendedIds?: string[];
  studyArea?: { center: { latitude: number; longitude: number }; radiusKm: number } | null;
  onSelect: (id: string) => void;
  locale: 'en' | 'fr';
  focusVersion?: number;
  center?: readonly [number, number];
  routes?: readonly AgencyMapRoute[];
  pois?: readonly StrategyPoiFeature[];
  poiRadiusMeters?: number;
  pinnedPlaces?: readonly MapPinnedPlace[];
  pinnedPlacesVersion?: number;
  layerVisibility?: MapLayerVisibility;
  onToggleLayer?: (key: keyof MapLayerVisibility) => void;
  onViewportChange?: (viewport: AgencyMapViewport) => void;
  flyToTarget?: { latitude: number; longitude: number; zoom?: number; version: number } | null;
  showUntiled?: boolean;
  panelLayout?: string;
}

interface AgencyMapRoute {
  id: string;
  points: { latitude: number; longitude: number }[];
  weightShare?: number;
}

const DEFAULT_CENTER: [number, number] = [6.46, 3.42];

function studyOuterRadiusKm(radiusKm: number): number {
  if (!Number.isFinite(radiusKm) || radiusKm <= 0) return 0;
  if (radiusKm < 2) return (radiusKm * 5) / 3;
  return Math.min(18, Math.round(radiusKm * 2.5 * 10) / 10);
}

function offsetLanePoints(
  map: LeafletMap,
  points: FlowPoint[],
  pxOffset: number,
): [number, number][] {
  if (pxOffset === 0 || points.length < 2) {
    return points.map(({ latitude, longitude }) => [latitude, longitude]);
  }
  const projected = points.map((p) => map.latLngToLayerPoint([p.latitude, p.longitude]));
  return projected.map((pt, i) => {
    const prev = projected[Math.max(0, i - 1)];
    const next = projected[Math.min(projected.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return [points[i].latitude, points[i].longitude];
    // Right-hand side of travel in screen space (+y down): (-dy, dx) / len
    const shifted = pt.add([-dy * (pxOffset / len), dx * (pxOffset / len)]);
    const ll = map.layerPointToLatLng(shifted);
    return [ll.lat, ll.lng];
  });
}

function validPoint(site: Pick<AgencyMapSite, 'latitude' | 'longitude'>): boolean {
  return (
    Number.isFinite(site.latitude) &&
    Number.isFinite(site.longitude) &&
    Math.abs(site.latitude) <= 90 &&
    Math.abs(site.longitude) <= 180
  );
}

function motionAllowed(): boolean {
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function mapPadding(map: LeafletMap, hasSelection: boolean) {
  // Match the UI breakpoint: map width excludes the desktop navigation rail.
  if (window.matchMedia('(max-width: 899px)').matches) {
    return {
      paddingTopLeft: [36, 48] as [number, number],
      paddingBottomRight: [36, 90] as [number, number],
    };
  }
  const rectangle = map.getContainer().getBoundingClientRect();
  const stage = map.getContainer().closest('.agency-map-stage');
  const visible = (selector: string) => {
    const elements = stage?.querySelectorAll<HTMLElement>(selector) ?? [];
    for (const element of elements) {
      if (element.closest('.journey-filter-popover')) continue;
      const bounds = element.getBoundingClientRect();
      if (bounds.width > 0 && bounds.height > 0) return bounds;
    }
    return null;
  };
  const card =
    visible('[data-map-panel="rail"]') ??
    visible('[data-map-panel="left"]') ??
    (hasSelection ? visible('.agency-board') : null);
  const planner =
    visible('[data-map-panel="assistant"]') ??
    visible('[data-map-panel="right"]') ??
    visible('.agency-planner');
  const analysis = visible('[data-map-panel="analysis"]');
  const review = visible('[data-map-panel="review"]');
  const controls = visible('.agency-map-controls');
  // Include the full 44px pin, its stem and a gap, rather than only its anchor.
  const right = planner ? Math.max(36, rectangle.right - planner.left + 32) : 36;
  // In a study or review the zoom controls occupy only the left edge.
  const bottom = controls && !analysis && !review ? 64 : 64;
  const leftPanel = review && rectangle.right - review.right > 185 ? review : card;
  const left = leftPanel
    ? Math.min(Math.max(36, leftPanel.right - rectangle.left + 32), rectangle.width - right - 100)
    : 36;
  const topPanel = analysis ?? (review && leftPanel !== review ? review : null);
  const top = topPanel
    ? Math.min(topPanel.bottom - rectangle.top + 58, rectangle.height - bottom - 100)
    : 72;
  return {
    paddingTopLeft: [Math.max(36, left), Math.max(64, top)] as [number, number],
    paddingBottomRight: [right, bottom] as [number, number],
  };
}

export function AgencyMap({
  sites,
  selectedId,
  shortlistIds,
  recommendedIds = [],
  studyArea = null,
  onSelect,
  locale,
  focusVersion = 0,
  center = DEFAULT_CENTER,
  routes,
  pois,
  poiRadiusMeters = 500,
  pinnedPlaces = [],
  pinnedPlacesVersion = 0,
  layerVisibility,
  onToggleLayer,
  onViewportChange,
  flyToTarget = null,
  showUntiled = false,
  panelLayout,
}: AgencyMapProps) {
  const layers: MapLayerVisibility = {
    unselectedBoards: layerVisibility?.unselectedBoards ?? true,
    recommendedBoards: layerVisibility?.recommendedBoards ?? true,
    inPlanBoards: layerVisibility?.inPlanBoards ?? true,
    pois: layerVisibility?.pois ?? true,
    poiRings: layerVisibility?.poiRings ?? true,
    trafficFlows: layerVisibility?.trafficFlows ?? true,
    corridorRings: layerVisibility?.corridorRings ?? true,
    customPlaces: layerVisibility?.customPlaces ?? true,
    boardFormat: layerVisibility?.boardFormat ?? 'all',
    relevantOnly: layerVisibility?.relevantOnly ?? false,
    focusSiteIds: layerVisibility?.focusSiteIds ?? null,
  };
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const leafletRef = useRef<typeof import('leaflet') | null>(null);
  const markersRef = useRef(new Map<string, { marker: Marker; state: string }>());
  const distanceLayerRef = useRef<LayerGroup | null>(null);
  const onSelectRef = useRef(onSelect);
  const onViewportChangeRef = useRef(onViewportChange);
  const sitesRef = useRef(sites);
  const selectedRef = useRef(selectedId);
  const [ready, setReady] = useState(false);
  const [mapVersion, setMapVersion] = useState(0);
  const [tilesReady, setTilesReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryVersion, setRetryVersion] = useState(0);
  onSelectRef.current = onSelect;
  onViewportChangeRef.current = onViewportChange;
  sitesRef.current = sites;
  selectedRef.current = selectedId;
  const fr = locale === 'fr';
  const coordinateKey = sites
    .map((site) => `${site.id}:${site.latitude}:${site.longitude}`)
    .join('|');
  const labels = {
    registered: fr ? 'Panneaux' : 'Boards',
    recommended: fr ? 'Recommandé' : 'Recommended',
    shortlisted: fr ? 'Dans le plan' : 'In plan',
    selected: fr ? 'Sélectionné' : 'Selected',
    straightLine: fr ? 'à vol d’oiseau' : 'straight-line',
  };

  const fitInventory = () => {
    const map = mapRef.current;
    const L = leafletRef.current;
    const points = sitesRef.current.filter(validPoint);
    const shortlisted = /^(review|compare):/.test(panelLayout ?? '')
      ? points.filter((site) => shortlistIds.includes(site.id))
      : [];
    const shown = shortlisted.length ? shortlisted : points;
    if (!map || !L) return;
    if (!points.length) {
      map.setView([center[0], center[1]], 10, { animate: motionAllowed() });
      return;
    }
    map.fitBounds(L.latLngBounds(shown.map((site) => [site.latitude, site.longitude])), {
      ...mapPadding(map, selectedRef.current !== null),
      maxZoom: 15,
      animate: motionAllowed(),
      duration: 0.5,
    });
  };

  useEffect(() => {
    if (!SITE_MAP_ENABLED && !showUntiled) return;
    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;
    let loadTimeout: ReturnType<typeof setTimeout> | null = null;
    let tiles: TileLayer | null = null;
    setReady(false);
    setFailed(false);
    setTilesReady(false);
    void (async () => {
      try {
        const L = await import('leaflet');
        await import('leaflet/dist/leaflet.css');
        if (cancelled || !canvasRef.current) return;
        leafletRef.current = L;
        const map = L.map(canvasRef.current, {
          zoomControl: false,
          attributionControl: false,
          scrollWheelZoom: true,
          zoomAnimation: motionAllowed(),
          fadeAnimation: motionAllowed(),
          markerZoomAnimation: motionAllowed(),
        }).setView(DEFAULT_CENTER, 10);
        mapRef.current = map;
        L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);
        L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 100 }).addTo(map);
        const tileUrl = () =>
          LOCAL_REVIEW_OSM_MAP
            ? SITE_MAP_TILES_URL
            : SITE_MAP_TILES_URL.replace(
                'streets-v12',
                document.documentElement.dataset.theme === 'dark' ? 'dark-v11' : 'streets-v12',
              );
        if (SITE_MAP_ENABLED) {
          tiles = L.tileLayer(tileUrl(), SITE_MAP_TILE_OPTIONS).addTo(map);
          let tileErrors = 0;
          let loadedThisRequest = false;
          tiles.on('loading', () => {
            loadedThisRequest = false;
            tileErrors = 0;
          });
          tiles.on('tileload', () => {
            if (cancelled) return;
            loadedThisRequest = true;
            tileErrors = 0;
            if (loadTimeout) clearTimeout(loadTimeout);
            setTilesReady(true);
            setFailed(false);
          });
          tiles.on('tileerror', () => {
            tileErrors += 1;
            if (!cancelled && !loadedThisRequest && tileErrors >= 3) setFailed(true);
          });
          loadTimeout = setTimeout(() => {
            if (!cancelled && !loadedThisRequest) setFailed(true);
          }, 15000);
          themeObserver = new MutationObserver(() => tiles?.setUrl(tileUrl()));
          themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme'],
          });
        }
        resizeObserver = new ResizeObserver(() => {
          map.invalidateSize({ animate: false });
          const selected = sitesRef.current.find(
            (site) => site.id === selectedRef.current && validPoint(site),
          );
          if (selected)
            map.panInside([selected.latitude, selected.longitude], {
              ...mapPadding(map, true),
              animate: false,
            });
        });
        resizeObserver.observe(canvasRef.current);
        // Cached module imports can batch ready=false/true during retry. The new
        // instance must still rebuild every marker, path and viewport effect.
        setMapVersion((version) => version + 1);
        setReady(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      if (loadTimeout) clearTimeout(loadTimeout);
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      distanceLayerRef.current = null;
      markersRef.current.clear();
      mapRef.current?.remove();
      mapRef.current = null;
      leafletRef.current = null;
    };
  }, [retryVersion, showUntiled]);

  useEffect(() => {
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!ready || !map || !L) return;
    const formatFilter = layers.boardFormat ?? 'all';
    const focusSet =
      Array.isArray(layers.focusSiteIds) && layers.focusSiteIds.length > 0
        ? new Set(layers.focusSiteIds)
        : null;
    const visibleSites = sites.filter((site) => {
      if (!validPoint(site)) return false;
      const selected = selectedId === site.id;
      const inPlan = shortlistIds.includes(site.id);
      const recommended = recommendedIds.includes(site.id);
      if (selected) return true;
      if (focusSet && !focusSet.has(site.id)) return false;
      if (formatFilter !== 'all' && site.format && site.format !== formatFilter) return false;
      if (inPlan) return layers.inPlanBoards;
      if (recommended) return layers.recommendedBoards;
      return layers.unselectedBoards;
    });
    const visibleIds = new Set(visibleSites.map((site) => site.id));
    for (const [id, entry] of markersRef.current) {
      if (!visibleIds.has(id)) {
        entry.marker.remove();
        markersRef.current.delete(id);
      }
    }
    const denseNetwork = visibleSites.length > 35;
    for (const site of visibleSites) {
      const shortlistIndex = shortlistIds.indexOf(site.id);
      const selected = selectedId === site.id;
      const recommended = recommendedIds.includes(site.id);
      const secondary = site.isDemo || site.isResearchReference;
      const dense = denseNetwork && !selected && shortlistIndex < 0 && !recommended;
      const state = `${selected ? 'selected' : shortlistIndex >= 0 ? 'shortlisted' : recommended ? 'recommended' : secondary ? 'secondary' : 'registered'}:${shortlistIndex}:${recommended}:${dense ? 'd' : 'f'}`;
      const label = `${site.name} · ${selected ? labels.selected : shortlistIndex >= 0 ? `${labels.shortlisted} ${displayNumber(shortlistIndex + 1, locale, { maximumFractionDigits: 0 })}` : recommended ? labels.recommended : labels.registered}`;
      let entry = markersRef.current.get(site.id);
      if (!entry || entry.state !== state) {
        const pin = document.createElement('span');
        pin.setAttribute('aria-hidden', 'true');
        let icon;
        if (dense) {
          pin.className = `agency-map-pin is-dense${secondary ? ' is-secondary' : ''}`;
          const dot = document.createElement('span');
          dot.className = 'agency-map-pin-dot';
          pin.appendChild(dot);
          icon = L.divIcon({
            html: pin,
            className: 'agency-map-marker is-dense-marker',
            iconSize: [16, 16],
            iconAnchor: [8, 8],
            tooltipAnchor: [0, -10],
          });
        } else {
          pin.className = `agency-map-pin ${selected ? 'is-selected' : shortlistIndex >= 0 ? 'is-shortlisted' : recommended ? 'is-recommended' : ''}${secondary ? ' is-secondary' : ''}`;
          const board = document.createElement('span');
          board.className = 'agency-map-pin-board';
          if (shortlistIndex >= 0)
            board.textContent = displayNumber(shortlistIndex + 1, locale, {
              maximumFractionDigits: 0,
            });
          else {
            const slots = document.createElement('span');
            slots.className = 'agency-map-pin-slots';
            board.appendChild(slots);
          }
          const stem = document.createElement('span');
          stem.className = 'agency-map-pin-stem';
          const foot = document.createElement('span');
          foot.className = 'agency-map-pin-foot';
          pin.append(board, stem, foot);
          icon = L.divIcon({
            html: pin,
            className: 'agency-map-marker',
            iconSize: [44, 52],
            iconAnchor: [22, 46],
            tooltipAnchor: [0, -42],
          });
        }
        if (entry) {
          entry.marker.setIcon(icon);
          entry.state = state;
        } else {
          const marker = L.marker([site.latitude, site.longitude], {
            icon,
            keyboard: true,
            title: label,
            riseOnHover: true,
          });
          marker.on('click', () => onSelectRef.current(site.id));
          marker.addTo(map);
          entry = { marker, state };
          markersRef.current.set(site.id, entry);
        }
      }
      entry.marker.setLatLng([site.latitude, site.longitude]);
      entry.marker.setZIndexOffset(
        selected ? 1000 : shortlistIndex >= 0 ? 600 : recommended ? 400 : 0,
      );
      const element = entry.marker.getElement();
      if (element) {
        element.setAttribute('role', 'button');
        element.setAttribute('aria-label', label);
        element.setAttribute('aria-pressed', String(selected));
        element.setAttribute('title', label);
        element.dataset.siteId = site.id;
        element.onkeydown = (event) => {
          if (event.key === ' ' || event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            onSelectRef.current(site.id);
          }
        };
      }
      const tooltipText = document.createElement('span');
      tooltipText.textContent = site.isResearchReference
        ? `${site.name} · ${fr ? 'source publique, position non vérifiée' : 'research, location unverified'}`
        : site.name;
      if (entry.marker.getTooltip()) entry.marker.setTooltipContent(tooltipText);
      else
        entry.marker.bindTooltip(tooltipText, {
          direction: 'top',
          className: 'agency-map-name-tooltip',
        });
    }
  }, [
    ready,
    mapVersion,
    sites,
    selectedId,
    shortlistIds,
    recommendedIds,
    locale,
    layers.unselectedBoards,
    layers.recommendedBoards,
    layers.inPlanBoards,
    layers.boardFormat,
    layers.focusSiteIds,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!ready || !map || !L || !studyArea || !layers.corridorRings) return;
    const { center: c, radiusKm } = studyArea;
    if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude) || radiusKm <= 0) return;
    const group = L.layerGroup().addTo(map);
    const outerKm = studyOuterRadiusKm(radiusKm);
    L.circle([c.latitude, c.longitude], {
      radius: outerKm * 1000,
      interactive: false,
      weight: 1,
      dashArray: '4 6',
      fillOpacity: 0.02,
      className: 'agency-map-study-catchment',
    }).addTo(group);
    L.circle([c.latitude, c.longitude], {
      radius: radiusKm * 1000,
      interactive: false,
      weight: 1.5,
      dashArray: '6 5',
      fillOpacity: 0.05,
      className: 'agency-map-study-local',
    }).addTo(group);
    return () => {
      group.remove();
    };
  }, [ready, mapVersion, studyArea?.center.latitude, studyArea?.center.longitude, studyArea?.radiusKm, layers.corridorRings]);

  useEffect(() => {
    if (ready) fitInventory();
    // Selection/style changes should preserve the planner's current map view.
  }, [ready, mapVersion, coordinateKey, focusVersion, center[0], center[1]]);

  useEffect(() => {
    const map = mapRef.current;
    const site = sites.find((point) => point.id === selectedId && validPoint(point));
    if (ready && map && site) {
      map.panInside([site.latitude, site.longitude], {
        ...mapPadding(map, true),
        animate: motionAllowed(),
      });
    }
  }, [ready, mapVersion, selectedId, coordinateKey]);

  useEffect(() => {
    const map = mapRef.current;
    const L = leafletRef.current;
    const stage = canvasRef.current?.closest('.agency-map-stage');
    if (!ready || !map || !L || !stage || !panelLayout) return;
    const routed = routes?.flatMap(({ points }) => points.filter(validPoint)) ?? [];
    let frame = 0;
    function adjust() {
      if (!map || !L) return;
      const selected = sitesRef.current.find(
        (site) => site.id === selectedRef.current && validPoint(site),
      );
      const reviewing = /^(review|compare):/.test(panelLayout ?? '');
      const included = reviewing
        ? sitesRef.current.filter((site) => shortlistIds.includes(site.id) && validPoint(site))
        : [];
      const padding = mapPadding(map, Boolean(selected));
      if (routed.length || included.length) {
        map.fitBounds(
          L.latLngBounds(
            [...routed, ...included, ...(selected ? [selected] : [])].map(
              ({ latitude, longitude }) => [latitude, longitude],
            ),
          ),
          {
            ...padding,
            maxZoom: 15,
            animate: false,
          },
        );
      } else if (selected)
        map.panInside([selected.latitude, selected.longitude], { ...padding, animate: false });
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(adjust);
    }
    const observer = new ResizeObserver(schedule);
    for (const panel of stage.querySelectorAll('[data-map-panel]')) observer.observe(panel);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [ready, mapVersion, coordinateKey, panelLayout, routes, shortlistIds]);

  useEffect(() => {
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!ready || !map || !L) return;
    distanceLayerRef.current?.remove();
    const group = L.layerGroup().addTo(map);
    distanceLayerRef.current = group;
    const first = sites.find((site) => site.id === shortlistIds[0] && validPoint(site));
    const second = sites.find((site) => site.id === shortlistIds[1] && validPoint(site));
    if (first && second) {
      const label = document.createElement('span');
      const researched = first.isResearchReference || second.isResearchReference;
      label.textContent = `1 → 2 · ${researched ? '≈ ' : ''}${displayNumber(straightLineDistanceKm(first, second)!, locale, { maximumFractionDigits: researched ? 1 : 2 })} km ${labels.straightLine}${researched ? (fr ? ' · points publiés' : ' · published points') : ''}`;
      label.title = researched
        ? fr
          ? 'Positions publiées non vérifiées sur place ; précision inconnue. Distance indicative.'
          : 'Published locations are not field verified; accuracy unknown. Indicative distance.'
        : first.isDemo || second.isDemo
          ? fr
            ? 'Calcul à vol d’oiseau à partir de coordonnées fictives'
            : 'Straight-line calculation from sample coordinates'
          : fr
            ? 'Calcul géodésique à partir des coordonnées enregistrées'
            : 'Geodesic calculation from registered coordinates';
      const line = L.polyline(
        [
          [first.latitude, first.longitude],
          [second.latitude, second.longitude],
        ],
        {
          color: getComputedStyle(canvasRef.current!).getPropertyValue('--color-warning').trim(),
          weight: 2,
          dashArray: '7 7',
          interactive: false,
          className: 'agency-map-distance-line',
        },
      ).addTo(group);
      line.bindTooltip(label, {
        permanent: true,
        direction: 'center',
        className: 'agency-map-distance-label',
        opacity: 1,
      });
    }
    return () => {
      group.remove();
      if (distanceLayerRef.current === group) distanceLayerRef.current = null;
    };
  }, [ready, mapVersion, sites, shortlistIds, locale]);

  useEffect(() => {
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!ready || !map || !L || !routes?.length || !layers.trafficFlows) return;
    const chains = aggregateDirectionalFlows(routes, validPoint);
    if (!chains.length) return;

    const group = L.layerGroup().addTo(map);

    const drawFlows = () => {
      group.clearLayers();
      const placedChevrons: Array<{ x: number; y: number }> = [];
      const minChevronDistPx = 68;
      const renderedChains: Array<{
        chain: (typeof chains)[number];
        latLngs: [number, number][];
      }> = [];

      for (const chain of chains) {
        const laneOffsetPx = chain.hasOpposite ? 3.2 : 0;
        const latLngs = offsetLanePoints(map, chain.points, laneOffsetPx);
        renderedChains.push({ chain, latLngs });

        const coreWeight = 1.8 + 3.4 * Math.sqrt(chain.intensity);
        const coreOpacity =
          chain.tier === 'high' ? 0.92 : chain.tier === 'mid' ? 0.7 : 0.36;

        // Soft ambient glow underlay for primary & medium arterials.
        if (chain.tier !== 'low') {
          L.polyline(latLngs, {
            weight: coreWeight + 5,
            opacity: chain.tier === 'high' ? 0.18 : 0.1,
            lineCap: 'round',
            lineJoin: 'round',
            interactive: false,
            className: `agency-map-demand-glow is-tier-${chain.tier}`,
          }).addTo(group);
        }

        // Crisp aggregated directional corridor ribbon.
        L.polyline(latLngs, {
          weight: coreWeight,
          opacity: coreOpacity,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
          className: `agency-map-demand-route is-tier-${chain.tier}`,
        }).addTo(group);

        // Subtle animated flow dash marching in direction of travel on primary/medium arterials.
        if (chain.tier !== 'low') {
          L.polyline(latLngs, {
            weight: Math.max(1.5, coreWeight * 0.45),
            opacity: chain.tier === 'high' ? 0.72 : 0.44,
            dashArray: chain.tier === 'high' ? '6 18' : '4 20',
            lineCap: 'round',
            interactive: false,
            className: `agency-map-demand-pulse is-tier-${chain.tier}`,
          }).addTo(group);
        }
      }

      // Place sleek, collision-spaced directional chevrons prioritizing the heaviest arterials first.
      const byPriority = [...renderedChains].sort((a, b) => b.chain.intensity - a.chain.intensity);
      for (const { chain, latLngs } of byPriority) {
        if (chain.tier === 'low' && placedChevrons.length >= 16) continue;
        if (placedChevrons.length >= 28) break;
        const screenPts = latLngs.map((ll) => map.latLngToContainerPoint(ll));
        let totalPx = 0;
        const cumPx = [0];
        for (let i = 1; i < screenPts.length; i++) {
          totalPx += screenPts[i].distanceTo(screenPts[i - 1]);
          cumPx.push(totalPx);
        }
        if (totalPx < 28) continue;

        const targetCount = Math.min(3, Math.max(1, Math.floor(totalPx / 95)));
        for (let k = 0; k < targetCount; k++) {
          const targetDist = ((k + 0.5) / targetCount) * totalPx;
          let segIdx = 0;
          while (segIdx < cumPx.length - 2 && cumPx[segIdx + 1] < targetDist) segIdx++;
          const segLen = Math.max(1e-4, cumPx[segIdx + 1] - cumPx[segIdx]);
          const frac = Math.max(0, Math.min(1, (targetDist - cumPx[segIdx]) / segLen));
          const p0 = screenPts[segIdx];
          const p1 = screenPts[segIdx + 1];
          const cx = p0.x + (p1.x - p0.x) * frac;
          const cy = p0.y + (p1.y - p0.y) * frac;

          if (placedChevrons.some((c) => Math.hypot(c.x - cx, c.y - cy) < minChevronDistPx)) {
            continue;
          }

          // Smooth tangent using neighboring vertices so chevrons align smoothly with road curves.
          const tanStart = screenPts[Math.max(0, segIdx - 1)];
          const tanEnd = screenPts[Math.min(screenPts.length - 1, segIdx + 2)];
          const dx = tanEnd.x - tanStart.x;
          const dy = tanEnd.y - tanStart.y;
          if (Math.hypot(dx, dy) < 2) continue;
          const bearing = (Math.atan2(dx, -dy) * 180) / Math.PI;

          placedChevrons.push({ x: cx, y: cy });
          const chevronSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          chevronSvg.setAttribute('viewBox', '0 0 14 14');
          chevronSvg.setAttribute('aria-hidden', 'true');
          chevronSvg.style.transform = `rotate(${bearing.toFixed(1)}deg)`;
          const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          path.setAttribute('d', 'M3 9.5 L7 4 L11 9.5');
          path.setAttribute('fill', 'none');
          path.setAttribute('stroke', 'currentColor');
          path.setAttribute('stroke-width', '2.3');
          path.setAttribute('stroke-linecap', 'round');
          path.setAttribute('stroke-linejoin', 'round');
          chevronSvg.append(path);
          const wrap = document.createElement('span');
          wrap.className = `agency-map-chevron-wrap is-tier-${chain.tier}`;
          wrap.append(chevronSvg);

          L.marker(map.containerPointToLatLng([cx, cy]), {
            interactive: false,
            keyboard: false,
            pane: 'overlayPane',
            icon: L.divIcon({
              html: wrap,
              className: 'agency-map-demand-chevron',
              iconSize: [14, 14],
              iconAnchor: [7, 7],
            }),
          }).addTo(group);
        }
      }
    };

    drawFlows();
    map.on('zoomend', drawFlows);
    return () => {
      map.off('zoomend', drawFlows);
      group.remove();
    };
  }, [ready, mapVersion, routes, layers.trafficFlows]);

  // Slice 7: Map-Sourced POI markers & trade-zone radius rings
  useEffect(() => {
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!ready || !map || !L || !pois || pois.length === 0 || !layers.pois) return;

    const group = L.layerGroup().addTo(map);
    const validPois = pois.filter(
      (poi) =>
        Number.isFinite(poi.latitude) &&
        Number.isFinite(poi.longitude) &&
        Math.abs(poi.latitude) <= 90 &&
        Math.abs(poi.longitude) <= 180,
    );

    for (const poi of validPois) {
      const statusClass =
        poi.coverageStatus === 'covered'
          ? 'is-covered'
          : poi.coverageStatus === 'no_listed_inventory'
            ? 'is-gap'
            : 'is-unselected';

      // Trade-zone radius ring
      if (layers.poiRings) {
        L.circle([poi.latitude, poi.longitude], {
          radius: poiRadiusMeters,
          className: `agency-map-poi-ring ${statusClass}`,
          weight: poi.coverageStatus === 'covered' ? 1.8 : 1.5,
          dashArray: poi.coverageStatus === 'no_listed_inventory' ? '5 5' : '6 4',
          fillOpacity: poi.coverageStatus === 'covered' ? 0.11 : poi.coverageStatus === 'no_listed_inventory' ? 0.13 : 0.06,
          interactive: false,
        }).addTo(group);
      }

      // Safe DOM-built POI pin icon (never uses innerHTML on untrusted names)
      const pinEl = document.createElement('span');
      pinEl.className = `agency-map-poi-pin ${statusClass}`;
      const coreEl = document.createElement('span');
      coreEl.className = 'agency-map-poi-pin-core';
      pinEl.append(coreEl);

      const tooltipEl = document.createElement('div');
      tooltipEl.className = 'agency-map-poi-tip';
      const titleEl = document.createElement('strong');
      titleEl.textContent = poi.name;
      const metaEl = document.createElement('span');
      if (poi.coverageStatus === 'covered') {
        metaEl.textContent = fr
          ? `Couvert · ${poi.nearestFaceCode ?? 'Panneau'} (${poi.nearestFaceDistanceMeters ?? '—'} m)`
          : `Covered · ${poi.nearestFaceCode ?? 'Board'} (${poi.nearestFaceDistanceMeters ?? '—'} m)`;
      } else if (poi.coverageStatus === 'no_listed_inventory') {
        metaEl.textContent = fr
          ? `Écart magasin · 0 panneau listé à ${poiRadiusMeters} m`
          : `Floor gap · 0 listed boards in ${poiRadiusMeters} m`;
      } else {
        metaEl.textContent = fr
          ? `Hors budget / non sélectionné · ${poi.nearbyEligibleFaceCount} panneau(x) à proximité`
          : `Unselected · ${poi.nearbyEligibleFaceCount} nearby board(s) outside active mix`;
      }
      tooltipEl.append(titleEl, metaEl);

      const marker = L.marker([poi.latitude, poi.longitude], {
        pane: 'markerPane',
        icon: L.divIcon({
          html: pinEl,
          className: `agency-map-poi-marker ${statusClass}`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        }),
      }).addTo(group);

      marker.bindTooltip(tooltipEl, {
        direction: 'top',
        offset: [0, -10],
        opacity: 0.96,
      });
    }

    return () => {
      group.remove();
    };
  }, [ready, mapVersion, pois, poiRadiusMeters, fr, layers.pois, layers.poiRings]);

  // Mapbox / Venue Pinned Places (labeled pins + optional proximity rings)
  useEffect(() => {
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!ready || !map || !L || !pinnedPlaces.length || !layers.customPlaces) return;

    const group = L.layerGroup().addTo(map);
    const validPlaces = pinnedPlaces.filter(
      (p) =>
        Number.isFinite(p.latitude) &&
        Number.isFinite(p.longitude) &&
        Math.abs(p.latitude) <= 90 &&
        Math.abs(p.longitude) <= 180,
    );
    const showInlineLabels = validPlaces.length <= 18;

    for (const place of validPlaces) {
      if (layers.poiRings && place.radiusMeters && place.radiusMeters > 0) {
        L.circle([place.latitude, place.longitude], {
          radius: place.radiusMeters,
          className: 'agency-map-place-ring',
          weight: 1.4,
          dashArray: '5 4',
          fillOpacity: 0.08,
          interactive: false,
        }).addTo(group);
      }

      const wrapEl = document.createElement('span');
      wrapEl.className = 'agency-map-place-wrap';
      const dotEl = document.createElement('span');
      dotEl.className = 'agency-map-place-dot';
      wrapEl.append(dotEl);
      if (showInlineLabels) {
        const lblEl = document.createElement('span');
        lblEl.className = 'agency-map-place-label';
        lblEl.textContent = place.name;
        wrapEl.append(lblEl);
      }

      const tooltipEl = document.createElement('div');
      tooltipEl.className = 'agency-map-poi-tip';
      const titleEl = document.createElement('strong');
      titleEl.textContent = place.name;
      const metaEl = document.createElement('span');
      const srcLabel = place.source === 'mapbox' ? 'Mapbox Places' : place.source === 'osm' ? 'OSM Venue' : 'Pinned';
      const boardMeta =
        place.nearestFaceCode && place.nearestFaceDistanceMeters != null
          ? ` · ${fr ? 'Panneau le plus proche' : 'Nearest board'}: ${place.nearestFaceCode} (${place.nearestFaceDistanceMeters} m)`
          : '';
      metaEl.textContent = `${place.category} · ${srcLabel}${boardMeta}`;
      tooltipEl.append(titleEl, metaEl);

      const marker = L.marker([place.latitude, place.longitude], {
        pane: 'markerPane',
        zIndexOffset: 500,
        icon: L.divIcon({
          html: wrapEl,
          className: 'agency-map-place-marker',
          iconSize: [24, 24],
          iconAnchor: [11, 11],
        }),
      }).addTo(group);
      marker.bindTooltip(tooltipEl, { direction: 'top', offset: [0, -14], opacity: 0.96 });
    }

    return () => {
      group.remove();
    };
  }, [ready, mapVersion, pinnedPlaces, layers.customPlaces, layers.poiRings, fr]);

  // Auto-fit map when new pinned places are dropped by Co-Planner
  useEffect(() => {
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!ready || !map || !L || !pinnedPlacesVersion || !pinnedPlaces.length) return;
    const valid = pinnedPlaces.filter(
      (p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude),
    );
    if (!valid.length) return;
    if (valid.length === 1) {
      map.flyTo([valid[0].latitude, valid[0].longitude], 14, { animate: motionAllowed(), duration: 0.6 });
    } else {
      map.fitBounds(
        L.latLngBounds(valid.map((p) => [p.latitude, p.longitude] as [number, number])),
        { ...mapPadding(map, selectedRef.current !== null), maxZoom: 14, animate: motionAllowed() },
      );
    }
  }, [ready, mapVersion, pinnedPlacesVersion]);

  // Report live map viewport (bounds, center, zoom, visible boards) to workspace & Live Voice Co-Planner
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const emit = () => {
      const cb = onViewportChangeRef.current;
      if (!cb) return;
      const bounds = map.getBounds();
      const c = map.getCenter();
      let visibleBoardCount = 0;
      for (const s of sitesRef.current) {
        if (validPoint(s) && bounds.contains([s.latitude, s.longitude])) visibleBoardCount++;
      }
      cb({
        centerLat: Number(c.lat.toFixed(5)),
        centerLng: Number(c.lng.toFixed(5)),
        zoom: map.getZoom(),
        north: Number(bounds.getNorth().toFixed(5)),
        south: Number(bounds.getSouth().toFixed(5)),
        east: Number(bounds.getEast().toFixed(5)),
        west: Number(bounds.getWest().toFixed(5)),
        visibleBoardCount,
      });
    };
    const scheduleEmit = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(emit, 250);
    };
    emit();
    map.on('moveend', scheduleEmit);
    map.on('zoomend', scheduleEmit);
    return () => {
      if (timer) clearTimeout(timer);
      map.off('moveend', scheduleEmit);
      map.off('zoomend', scheduleEmit);
    };
  }, [ready, mapVersion]);

  // Live camera flyTo from Strategy panel or Live Voice Co-Planner
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !flyToTarget) return;
    if (
      !Number.isFinite(flyToTarget.latitude) ||
      !Number.isFinite(flyToTarget.longitude) ||
      Math.abs(flyToTarget.latitude) > 90 ||
      Math.abs(flyToTarget.longitude) > 180
    ) {
      return;
    }
    map.flyTo([flyToTarget.latitude, flyToTarget.longitude], flyToTarget.zoom ?? 13, {
      animate: motionAllowed(),
      duration: 0.65,
    });
  }, [ready, mapVersion, flyToTarget]);

  const unavailable = !SITE_MAP_ENABLED || failed;
  return (
    <div
      className={`agency-map${selectedId ? ' has-selection' : ''}${showUntiled && ready && unavailable ? ' is-untiled' : ''}`}
      data-testid="agency-map"
    >
      <div
        ref={canvasRef}
        className="agency-map-canvas"
        role="region"
        aria-label={fr ? 'Carte interactive des panneaux' : 'Interactive billboard map'}
        data-testid="agency-map-canvas"
      />
      {(!tilesReady || unavailable) && (
        <div className="agency-map-status" role="status" aria-live="polite">
          <MapPin size={22} aria-hidden="true" />
          <strong>
            {unavailable
              ? fr
                ? showUntiled
                  ? 'Fond de carte indisponible'
                  : 'Carte indisponible'
                : showUntiled
                  ? 'Basemap unavailable'
                  : 'Map unavailable'
              : fr
                ? 'Chargement de la carte'
                : 'Loading the map'}
          </strong>
          <p>
            {unavailable
              ? fr
                ? 'Vous pouvez toujours consulter et sélectionner les panneaux dans la liste.'
                : 'You can still browse and select boards from the inventory list.'
              : fr
                ? 'Vos panneaux apparaîtront ici.'
                : 'Your boards will appear here.'}
          </p>
          {failed && SITE_MAP_ENABLED && (
            <button type="button" onClick={() => setRetryVersion((value) => value + 1)}>
              <RotateCw size={15} aria-hidden="true" />
              {fr ? 'Réessayer' : 'Retry map'}
            </button>
          )}
        </div>
      )}
      {ready && (
        <>
          <div
            className="agency-map-controls"
            role="group"
            aria-label={fr ? 'Commandes de la carte' : 'Map controls'}
          >
            <div className="agency-map-north" title={fr ? 'Le nord est en haut' : 'North is up'}>
              <Compass size={21} aria-hidden="true" />
              <span>N</span>
            </div>
            <div className="agency-map-control-stack">
              <button
                type="button"
                aria-label={fr ? 'Zoom avant' : 'Zoom in'}
                onClick={() => mapRef.current?.zoomIn(1, { animate: motionAllowed() })}
              >
                <Plus size={20} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={fr ? 'Zoom arrière' : 'Zoom out'}
                onClick={() => mapRef.current?.zoomOut(1, { animate: motionAllowed() })}
              >
                <Minus size={20} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={fr ? 'Afficher tous les panneaux' : 'Fit all boards'}
                title={fr ? 'Afficher tous les panneaux' : 'Fit all boards'}
                onClick={fitInventory}
              >
                <LocateFixed size={20} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div
            className="agency-map-legend"
            aria-label={fr ? 'Légende et calques de la carte' : 'Map legend and layers'}
          >
            {onToggleLayer ? (
              <button
                type="button"
                className={`agency-map-legend-btn${!layers.unselectedBoards ? ' is-off' : ''}`}
                aria-pressed={layers.unselectedBoards}
                onClick={() => onToggleLayer('unselectedBoards')}
                title={fr ? 'Afficher/masquer les panneaux disponibles' : 'Toggle unselected background boards'}
              >
                <i className="agency-map-legend-symbol" aria-hidden="true" />
                {labels.registered}
              </button>
            ) : (
              <span>
                <i className="agency-map-legend-symbol" aria-hidden="true" />
                {labels.registered}
              </span>
            )}
            {recommendedIds.length > 0 &&
              (onToggleLayer ? (
                <button
                  type="button"
                  className={`agency-map-legend-btn${!layers.recommendedBoards ? ' is-off' : ''}`}
                  aria-pressed={layers.recommendedBoards}
                  onClick={() => onToggleLayer('recommendedBoards')}
                >
                  <i className="agency-map-legend-symbol is-recommended" aria-hidden="true" />
                  {labels.recommended}
                </button>
              ) : (
                <span>
                  <i className="agency-map-legend-symbol is-recommended" aria-hidden="true" />
                  {labels.recommended}
                </span>
              ))}
            {onToggleLayer ? (
              <button
                type="button"
                className={`agency-map-legend-btn${!layers.inPlanBoards ? ' is-off' : ''}`}
                aria-pressed={layers.inPlanBoards}
                onClick={() => onToggleLayer('inPlanBoards')}
              >
                <i className="agency-map-legend-symbol is-shortlisted" aria-hidden="true">
                  #
                </i>
                {labels.shortlisted}
              </button>
            ) : (
              <span>
                <i className="agency-map-legend-symbol is-shortlisted" aria-hidden="true">
                  #
                </i>
                {labels.shortlisted}
              </span>
            )}
            <span>
              <i className="agency-map-legend-symbol is-selected" aria-hidden="true" />
              {labels.selected}
            </span>
            {routes && routes.length > 0 &&
              (onToggleLayer ? (
                <button
                  type="button"
                  className={`agency-map-legend-btn${!layers.trafficFlows ? ' is-off' : ''}`}
                  aria-pressed={layers.trafficFlows}
                  onClick={() => onToggleLayer('trafficFlows')}
                >
                  <i className="agency-map-legend-flow" aria-hidden="true" />
                  {fr ? 'Flux modélisé relatif' : 'Relative modeled flow'}
                </button>
              ) : (
                <span>
                  <i className="agency-map-legend-flow" aria-hidden="true" />
                  {fr ? 'Flux modélisé relatif' : 'Relative modeled flow'}
                </span>
              ))}
            {studyArea &&
              (onToggleLayer ? (
                <button
                  type="button"
                  className={`agency-map-legend-btn${!layers.corridorRings ? ' is-off' : ''}`}
                  aria-pressed={layers.corridorRings}
                  onClick={() => onToggleLayer('corridorRings')}
                >
                  <i className="agency-map-legend-rings" aria-hidden="true" />
                  {fr
                    ? `${studyArea.radiusKm} km local · ${studyOuterRadiusKm(studyArea.radiusKm)} km bassin`
                    : `${studyArea.radiusKm} km local · ${studyOuterRadiusKm(studyArea.radiusKm)} km feeder`}
                </button>
              ) : (
                <span>
                  <i className="agency-map-legend-rings" aria-hidden="true" />
                  {fr
                    ? `${studyArea.radiusKm} km local · ${studyOuterRadiusKm(studyArea.radiusKm)} km bassin`
                    : `${studyArea.radiusKm} km local · ${studyOuterRadiusKm(studyArea.radiusKm)} km feeder`}
                </span>
              ))}
            {pois && pois.length > 0 && (
              <>
                {onToggleLayer ? (
                  <button
                    type="button"
                    className={`agency-map-legend-btn${!layers.pois ? ' is-off' : ''}`}
                    aria-pressed={layers.pois}
                    onClick={() => onToggleLayer('pois')}
                  >
                    <i className="agency-map-legend-poi is-covered" aria-hidden="true" />
                    {fr ? `POI couvert (${poiRadiusMeters} m)` : `Covered POI (${poiRadiusMeters}m)`}
                  </button>
                ) : (
                  <span>
                    <i className="agency-map-legend-poi is-covered" aria-hidden="true" />
                    {fr ? `POI couvert (${poiRadiusMeters} m)` : `Covered POI (${poiRadiusMeters}m)`}
                  </span>
                )}
                <span>
                  <i className="agency-map-legend-poi is-gap" aria-hidden="true" />
                  {fr ? 'Écart magasin' : 'Floor gap'}
                </span>
                {pois.some((p) => p.coverageStatus === 'unselected_or_unavailable') && (
                  <span>
                    <i className="agency-map-legend-poi" aria-hidden="true" />
                    {fr ? 'Hors mix / indisponible' : 'Unselected / busy'}
                  </span>
                )}
              </>
            )}
            {pinnedPlaces.length > 0 &&
              (onToggleLayer ? (
                <button
                  type="button"
                  className={`agency-map-legend-btn${!layers.customPlaces ? ' is-off' : ''}`}
                  aria-pressed={layers.customPlaces}
                  onClick={() => onToggleLayer('customPlaces')}
                >
                  <i className="agency-map-legend-poi is-place" aria-hidden="true" />
                  {fr ? `Lieux épinglés (${pinnedPlaces.length})` : `Pinned places (${pinnedPlaces.length})`}
                </button>
              ) : (
                <span>
                  <i className="agency-map-legend-poi is-place" aria-hidden="true" />
                  {fr ? `Lieux épinglés (${pinnedPlaces.length})` : `Pinned places (${pinnedPlaces.length})`}
                </span>
              ))}
            {onToggleLayer && (recommendedIds.length > 0 || shortlistIds.length > 0 || pinnedPlaces.length > 0 || (pois && pois.length > 0)) && (
              <button
                type="button"
                data-testid="map-relevant-only-toggle"
                className={`agency-map-legend-btn is-focus-pill${!layers.unselectedBoards ? ' is-active' : ''}`}
                aria-pressed={!layers.unselectedBoards}
                onClick={() => onToggleLayer('relevantOnly')}
              >
                {!layers.unselectedBoards
                  ? fr
                    ? 'Afficher tout l’inventaire'
                    : 'Show all inventory'
                  : fr
                    ? 'Pertinents uniquement'
                    : 'Relevant only'}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
