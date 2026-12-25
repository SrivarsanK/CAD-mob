import type { StyleSpecification } from "maplibre-gl";
import * as maplibregl from "maplibre-gl";

export type BasemapId = "dark" | "streets" | "light" | "satellite" | "offline";
export type BasemapTone = "dark" | "light";

export interface BasemapProvider {
  id: string;
  name: string;
  attribution: string;
  primarySourceId: string;
  style: string | StyleSpecification;
}

export interface BasemapDefinition {
  id: BasemapId;
  label: string;
  shortLabel: string;
  tone: BasemapTone;
  privacyLocalOnly: boolean;
  providers: readonly BasemapProvider[];
}

export interface OverlayPalette {
  hotspotFillStops: [number, string, number, string, number, string, number, string];
  hotspotFillOpacity: number;
  hotspotLineColor: string;
  hotspotLineOpacity: number;
  corridorCasingColor: string;
  corridorCasingOpacity: number;
  corridorLineColor: string;
  corridorLineOpacity: number;
  tripLineColor: string;
  tripLineOpacity: number;
  tripAffectedColor: string;
  tripAffectedOpacity: number;
  tripCasingColor: string;
  tripCasingOpacity: number;
  detourLineColor: string;
  stayFillColor: string;
  stayStrokeColor: string;
  closureFillColor: string;
  closureFillOpacity: number;
  closureOutlineColor: string;
  draftColor: string;
  draftPointStroke: string;
  vehicleStrokeColor: string;
  vehicleLabelColor: string;
  vehicleLabelHalo: string;
}

export const MAPLIBRE_WORKER_PATH = "/maplibre/maplibre-gl-worker.mjs";
export const DEFAULT_BASEMAP_ID: BasemapId = "dark";
export const OFFLINE_GRATICULE_SOURCE_ID = "cad-mob-offline-graticule";

let workerConfigured = false;

export function getMapLibreWorkerUrl(): string {
  const version = typeof maplibregl.getVersion === "function" ? maplibregl.getVersion() : "";
  return version
    ? `${MAPLIBRE_WORKER_PATH}?v=${encodeURIComponent(version)}`
    : MAPLIBRE_WORKER_PATH;
}

/**
 * MapLibre GL v6 derives its ESM worker path from `import.meta.url`, which breaks
 * inside Next.js hashed chunk directories. Pointing it at the versioned static worker
 * copied to `/maplibre/maplibre-gl-worker.mjs` guarantees GeoJSON and vector tile decoding
 * and prevents stale worker/renderer mismatches across upgrades.
 */
export function ensureMapLibreWorker(): void {
  if (workerConfigured || typeof window === "undefined") return;
  maplibregl.setWorkerUrl(getMapLibreWorkerUrl());
  workerConfigured = true;
}

export function isWebGLSupported(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return true;
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ??
      canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false });
    return Boolean(gl);
  } catch {
    return false;
  }
}

function makeRasterStyle(options: {
  sourceId: string;
  tiles: string[];
  attribution: string;
  background: string;
  maxzoom?: number;
  tileSize?: number;
  overlaySource?: {
    sourceId: string;
    tiles: string[];
    attribution: string;
    maxzoom?: number;
    opacity?: number;
  };
}): StyleSpecification {
  const sources: StyleSpecification["sources"] = {
    [options.sourceId]: {
      type: "raster",
      tiles: options.tiles,
      tileSize: options.tileSize ?? 256,
      maxzoom: options.maxzoom ?? 19,
      attribution: options.attribution,
    },
  };

  const layers: StyleSpecification["layers"] = [
    {
      id: "basemap-background",
      type: "background",
      paint: { "background-color": options.background },
    },
    {
      id: `${options.sourceId}-layer`,
      type: "raster",
      source: options.sourceId,
      minzoom: 0,
      maxzoom: 22,
    },
  ];

  if (options.overlaySource) {
    sources[options.overlaySource.sourceId] = {
      type: "raster",
      tiles: options.overlaySource.tiles,
      tileSize: 256,
      maxzoom: options.overlaySource.maxzoom ?? 19,
      attribution: options.overlaySource.attribution,
    };
    layers.push({
      id: `${options.overlaySource.sourceId}-layer`,
      type: "raster",
      source: options.overlaySource.sourceId,
      minzoom: 0,
      maxzoom: 22,
      paint: {
        "raster-opacity": options.overlaySource.opacity ?? 0.85,
      },
    });
  }

  return {
    version: 8,
    sources,
    layers,
  };
}

export function buildOfflineGraticuleGeoJson(
  bounds?: [[number, number], [number, number]] | null,
): GeoJSON.FeatureCollection {
  const minLon = bounds ? Math.max(-180, bounds[0][0] - 0.15) : -180;
  const maxLon = bounds ? Math.min(180, bounds[1][0] + 0.15) : 180;
  const minLat = bounds ? Math.max(-85, bounds[0][1] - 0.12) : -80;
  const maxLat = bounds ? Math.min(85, bounds[1][1] + 0.12) : 80;

  const span = Math.max(maxLon - minLon, maxLat - minLat, 0.02);
  let step = 10;
  if (span < 0.08) step = 0.005;
  else if (span < 0.25) step = 0.01;
  else if (span < 0.8) step = 0.025;
  else if (span < 3) step = 0.1;
  else if (span < 15) step = 0.5;
  else if (span < 60) step = 2;

  const features: GeoJSON.Feature[] = [];
  const maxLinesPerAxis = 80;

  const lonStart = Math.floor(minLon / step) * step;
  const lonCount = Math.min(maxLinesPerAxis, Math.ceil((maxLon - lonStart) / step) + 1);
  for (let i = 0; i <= lonCount; i += 1) {
    const lon = Number((lonStart + i * step).toFixed(6));
    if (lon < -180 || lon > 180) continue;
    const major = i % 4 === 0 ? 1 : 0;
    features.push({
      type: "Feature",
      properties: { axis: "lon", major },
      geometry: {
        type: "LineString",
        coordinates: [
          [lon, minLat],
          [lon, maxLat],
        ],
      },
    });
  }

  const latStart = Math.floor(minLat / step) * step;
  const latCount = Math.min(maxLinesPerAxis, Math.ceil((maxLat - latStart) / step) + 1);
  for (let i = 0; i <= latCount; i += 1) {
    const lat = Number((latStart + i * step).toFixed(6));
    if (lat < -85 || lat > 85) continue;
    const major = i % 4 === 0 ? 1 : 0;
    features.push({
      type: "Feature",
      properties: { axis: "lat", major },
      geometry: {
        type: "LineString",
        coordinates: [
          [minLon, lat],
          [maxLon, lat],
        ],
      },
    });
  }

  return { type: "FeatureCollection", features };
}

export function buildOfflineGridStyle(
  bounds?: [[number, number], [number, number]] | null,
): StyleSpecification {
  return {
    version: 8,
    sources: {
      [OFFLINE_GRATICULE_SOURCE_ID]: {
        type: "geojson",
        data: buildOfflineGraticuleGeoJson(bounds),
      },
    },
    layers: [
      {
        id: "offline-bg",
        type: "background",
        paint: { "background-color": "#090c14" },
      },
      {
        id: "offline-grid-minor",
        type: "line",
        source: OFFLINE_GRATICULE_SOURCE_ID,
        filter: ["==", ["get", "major"], 0],
        paint: {
          "line-color": "#1e293b",
          "line-width": 0.75,
          "line-opacity": 0.65,
        },
      },
      {
        id: "offline-grid-major",
        type: "line",
        source: OFFLINE_GRATICULE_SOURCE_ID,
        filter: ["==", ["get", "major"], 1],
        paint: {
          "line-color": "#334155",
          "line-width": 1.25,
          "line-opacity": 0.85,
        },
      },
    ],
  };
}

const OSM_RASTER_PROVIDER: BasemapProvider = {
  id: "osm-raster",
  name: "OpenStreetMap Raster",
  attribution: "&copy; OpenStreetMap contributors",
  primarySourceId: "osm-standard",
  style: makeRasterStyle({
    sourceId: "osm-standard",
    tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
    attribution: "&copy; OpenStreetMap contributors",
    background: "#f2efe9",
    maxzoom: 19,
  }),
};

const ESRI_DARK_GRAY_PROVIDER: BasemapProvider = {
  id: "esri-dark-gray",
  name: "Esri Dark Gray Canvas",
  attribution: "Tiles &copy; Esri, HERE, Garmin, OpenStreetMap contributors",
  primarySourceId: "esri-dark-base",
  style: makeRasterStyle({
    sourceId: "esri-dark-base",
    tiles: [
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    ],
    attribution: "Tiles &copy; Esri",
    background: "#1b1e26",
    maxzoom: 16,
    overlaySource: {
      sourceId: "esri-dark-ref",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      ],
      attribution: "Labels &copy; Esri",
      maxzoom: 16,
      opacity: 0.9,
    },
  }),
};

const ESRI_LIGHT_GRAY_PROVIDER: BasemapProvider = {
  id: "esri-light-gray",
  name: "Esri Light Gray Canvas",
  attribution: "Tiles &copy; Esri, HERE, Garmin, OpenStreetMap contributors",
  primarySourceId: "esri-light-base",
  style: makeRasterStyle({
    sourceId: "esri-light-base",
    tiles: [
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    ],
    attribution: "Tiles &copy; Esri",
    background: "#eef0f2",
    maxzoom: 16,
    overlaySource: {
      sourceId: "esri-light-ref",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      ],
      attribution: "Labels &copy; Esri",
      maxzoom: 16,
      opacity: 0.9,
    },
  }),
};

const ESRI_STREET_PROVIDER: BasemapProvider = {
  id: "esri-street",
  name: "Esri World Street Map",
  attribution: "Tiles &copy; Esri, OpenStreetMap contributors",
  primarySourceId: "esri-world-street",
  style: makeRasterStyle({
    sourceId: "esri-world-street",
    tiles: [
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
    ],
    attribution: "Tiles &copy; Esri",
    background: "#f4f2ee",
    maxzoom: 19,
  }),
};

const ESRI_SATELLITE_PROVIDER: BasemapProvider = {
  id: "esri-satellite",
  name: "Esri World Imagery",
  attribution: "Imagery &copy; Esri, Maxar, Earthstar Geographics",
  primarySourceId: "esri-world-imagery",
  style: makeRasterStyle({
    sourceId: "esri-world-imagery",
    tiles: [
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    ],
    attribution: "Imagery &copy; Esri, Maxar, Earthstar Geographics",
    background: "#0a0e14",
    maxzoom: 19,
    overlaySource: {
      sourceId: "esri-boundaries-ref",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
      ],
      attribution: "Labels &copy; Esri",
      maxzoom: 19,
      opacity: 0.82,
    },
  }),
};

const OFFLINE_GRID_PROVIDER: BasemapProvider = {
  id: "offline-grid",
  name: "Offline Coordinate Grid",
  attribution: "Private Local Canvas (0 external tile calls)",
  primarySourceId: OFFLINE_GRATICULE_SOURCE_ID,
  style: buildOfflineGridStyle(),
};

export const BASEMAP_DEFINITIONS: readonly BasemapDefinition[] = [
  {
    id: "dark",
    label: "Dark",
    shortLabel: "Dark",
    tone: "dark",
    privacyLocalOnly: false,
    providers: [
      {
        id: "openfreemap-dark",
        name: "OpenFreeMap Dark",
        attribution: "&copy; OpenFreeMap &copy; OpenMapTiles &copy; OpenStreetMap contributors",
        primarySourceId: "openmaptiles",
        style: "https://tiles.openfreemap.org/styles/dark",
      },
      ESRI_DARK_GRAY_PROVIDER,
      OSM_RASTER_PROVIDER,
      OFFLINE_GRID_PROVIDER,
    ],
  },
  {
    id: "streets",
    label: "Streets",
    shortLabel: "Streets",
    tone: "light",
    privacyLocalOnly: false,
    providers: [
      {
        id: "openfreemap-liberty",
        name: "OpenFreeMap Liberty",
        attribution: "&copy; OpenFreeMap &copy; OpenMapTiles &copy; OpenStreetMap contributors",
        primarySourceId: "openmaptiles",
        style: "https://tiles.openfreemap.org/styles/liberty",
      },
      OSM_RASTER_PROVIDER,
      ESRI_STREET_PROVIDER,
      OFFLINE_GRID_PROVIDER,
    ],
  },
  {
    id: "light",
    label: "Light",
    shortLabel: "Light",
    tone: "light",
    privacyLocalOnly: false,
    providers: [
      {
        id: "openfreemap-positron",
        name: "OpenFreeMap Positron",
        attribution: "&copy; OpenFreeMap &copy; OpenMapTiles &copy; OpenStreetMap contributors",
        primarySourceId: "openmaptiles",
        style: "https://tiles.openfreemap.org/styles/positron",
      },
      ESRI_LIGHT_GRAY_PROVIDER,
      OSM_RASTER_PROVIDER,
      OFFLINE_GRID_PROVIDER,
    ],
  },
  {
    id: "satellite",
    label: "Satellite",
    shortLabel: "Satellite",
    tone: "dark",
    privacyLocalOnly: false,
    providers: [ESRI_SATELLITE_PROVIDER, OSM_RASTER_PROVIDER, OFFLINE_GRID_PROVIDER],
  },
  {
    id: "offline",
    label: "Offline Grid",
    shortLabel: "Offline",
    tone: "dark",
    privacyLocalOnly: true,
    providers: [OFFLINE_GRID_PROVIDER],
  },
] as const;

/**
 * Only the active provider's primary source (e.g. `esri-world-imagery` for Satellite,
 * `openmaptiles` for OpenFreeMap) satisfies basemap readiness so secondary reference/label
 * overlays loading alone cannot cancel the fallback watchdog while primary imagery stalls.
 */
export function isPrimaryBasemapSourceLoaded(
  provider: Pick<BasemapProvider, "primarySourceId">,
  event: { sourceId?: string; isSourceLoaded?: boolean },
): boolean {
  return Boolean(event.isSourceLoaded) && event.sourceId === provider.primarySourceId;
}

export function getBasemapDefinition(id: BasemapId): BasemapDefinition {
  return BASEMAP_DEFINITIONS.find((b) => b.id === id) ?? BASEMAP_DEFINITIONS[0];
}

export function resolveBasemapProvider(
  basemapId: BasemapId,
  fallbackIndex: number,
  bounds?: [[number, number], [number, number]] | null,
): {
  definition: BasemapDefinition;
  provider: BasemapProvider;
  resolvedIndex: number;
  isFallback: boolean;
  canFallbackFurther: boolean;
} {
  const definition = getBasemapDefinition(basemapId);
  const clampedIndex = Math.max(0, Math.min(fallbackIndex, definition.providers.length - 1));
  const baseProvider = definition.providers[clampedIndex];
  const provider: BasemapProvider =
    baseProvider.id === "offline-grid"
      ? { ...baseProvider, style: buildOfflineGridStyle(bounds) }
      : baseProvider;

  return {
    definition,
    provider,
    resolvedIndex: clampedIndex,
    isFallback: clampedIndex > 0,
    canFallbackFurther: clampedIndex < definition.providers.length - 1,
  };
}

export function getOverlayPalette(basemapId: BasemapId): OverlayPalette {
  const def = getBasemapDefinition(basemapId);

  if (basemapId === "satellite") {
    return {
      hotspotFillStops: [0, "#1e1b4b", 35, "#5b21b6", 70, "#7c3aed", 100, "#38bdf8"],
      hotspotFillOpacity: 0.38,
      hotspotLineColor: "#ddd6fe",
      hotspotLineOpacity: 0.82,
      corridorCasingColor: "#090d16",
      corridorCasingOpacity: 0.85,
      corridorLineColor: "#22d3ee",
      corridorLineOpacity: 0.95,
      tripLineColor: "#a5b4fc",
      tripLineOpacity: 0.78,
      tripAffectedColor: "#fb7185",
      tripAffectedOpacity: 0.95,
      tripCasingColor: "#090d16",
      tripCasingOpacity: 0.65,
      detourLineColor: "#34d399",
      stayFillColor: "#fbbf24",
      stayStrokeColor: "#090d16",
      closureFillColor: "#ef4444",
      closureFillOpacity: 0.34,
      closureOutlineColor: "#fecaca",
      draftColor: "#fb923c",
      draftPointStroke: "#ffffff",
      vehicleStrokeColor: "#090d16",
      vehicleLabelColor: "#ffffff",
      vehicleLabelHalo: "#090d16",
    };
  }

  if (def.tone === "light") {
    return {
      hotspotFillStops: [0, "#ddd6fe", 35, "#a78bfa", 70, "#7c3aed", 100, "#0284c7"],
      hotspotFillOpacity: 0.28,
      hotspotLineColor: "#5b21b6",
      hotspotLineOpacity: 0.72,
      corridorCasingColor: "#ffffff",
      corridorCasingOpacity: 0.85,
      corridorLineColor: "#0369a1",
      corridorLineOpacity: 0.88,
      tripLineColor: "#4338ca",
      tripLineOpacity: 0.68,
      tripAffectedColor: "#e11d48",
      tripAffectedOpacity: 0.92,
      tripCasingColor: "#ffffff",
      tripCasingOpacity: 0.55,
      detourLineColor: "#059669",
      stayFillColor: "#d97706",
      stayStrokeColor: "#ffffff",
      closureFillColor: "#dc2626",
      closureFillOpacity: 0.24,
      closureOutlineColor: "#b91c1c",
      draftColor: "#ea580c",
      draftPointStroke: "#ffffff",
      vehicleStrokeColor: "#ffffff",
      vehicleLabelColor: "#0f172a",
      vehicleLabelHalo: "#ffffff",
    };
  }

  // Dark vector & Offline Grid
  return {
    hotspotFillStops: [0, "#1e1b4b", 35, "#4c1d95", 70, "#6d4aff", 100, "#38bdf8"],
    hotspotFillOpacity: 0.34,
    hotspotLineColor: "#a78bfa",
    hotspotLineOpacity: 0.62,
    corridorCasingColor: "#080b12",
    corridorCasingOpacity: 0.65,
    corridorLineColor: "#22d3ee",
    corridorLineOpacity: 0.82,
    tripLineColor: "#818cf8",
    tripLineOpacity: 0.64,
    tripAffectedColor: "#fb7185",
    tripAffectedOpacity: 0.92,
    tripCasingColor: "#080b12",
    tripCasingOpacity: 0.35,
    detourLineColor: "#34d399",
    stayFillColor: "#fbbf24",
    stayStrokeColor: "#0a0b0f",
    closureFillColor: "#ef4444",
    closureFillOpacity: 0.3,
    closureOutlineColor: "#f87171",
    draftColor: "#f97316",
    draftPointStroke: "#ffffff",
    vehicleStrokeColor: "#0a0b0f",
    vehicleLabelColor: "#f8fafc",
    vehicleLabelHalo: "#0a0b0f",
  };
}
