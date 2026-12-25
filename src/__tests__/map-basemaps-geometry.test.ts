import { describe, expect, it } from "vitest";
import {
  BASEMAP_DEFINITIONS,
  buildOfflineGraticuleGeoJson,
  buildOfflineGridStyle,
  DEFAULT_BASEMAP_ID,
  getBasemapDefinition,
  getMapLibreWorkerUrl,
  getOverlayPalette,
  isPrimaryBasemapSourceLoaded,
  resolveBasemapProvider,
} from "@/lib/map/basemaps";
import {
  boundsKey,
  buildCorridorsGeoJson,
  buildCurvedArc,
  buildTransitVehiclesGeoJson,
  computeBoundsFromPoints,
  computeVehiclesBounds,
  normalizeBounds,
  normalizeTransitVehicles,
  routeAccentColor,
  splitArcAtAntimeridian,
} from "@/lib/map/geometry";
import { isCustomFeedAuthorized, OFFLINE_GTFS_RT_SNAPSHOT } from "@/lib/transit/feeds";
import type { AnalysisReport } from "@/lib/wasm/types";

describe("Zero-key multi-provider basemap architecture", () => {
  it("exposes all 5 interactive basemaps defaulting to zero-key OpenFreeMap Dark", () => {
    expect(DEFAULT_BASEMAP_ID).toBe("dark");
    expect(BASEMAP_DEFINITIONS.map((b) => b.id)).toEqual([
      "dark",
      "streets",
      "light",
      "satellite",
      "offline",
    ]);

    const dark = resolveBasemapProvider("dark", 0);
    expect(dark.provider.style).toBe("https://tiles.openfreemap.org/styles/dark");
    expect(dark.isFallback).toBe(false);
    expect(dark.canFallbackFurther).toBe(true);

    const streets = resolveBasemapProvider("streets", 0);
    expect(streets.provider.style).toBe("https://tiles.openfreemap.org/styles/liberty");

    const light = resolveBasemapProvider("light", 0);
    expect(light.provider.style).toBe("https://tiles.openfreemap.org/styles/positron");
    expect(light.definition.tone).toBe("light");
  });

  it("versions the static MapLibre worker URL so upgrades bust stale browser caches", () => {
    const workerUrl = getMapLibreWorkerUrl();
    expect(workerUrl).toMatch(/^\/maplibre\/maplibre-gl-worker\.mjs\?v=\d+\.\d+/);
  });

  it("excludes API-key-gated CARTO endpoints and resolves clean fallback chains ending in Offline Grid", () => {
    for (const def of BASEMAP_DEFINITIONS) {
      expect(def.providers.length).toBeGreaterThanOrEqual(1);
      for (const provider of def.providers) {
        const serialized = JSON.stringify(provider.style);
        expect(serialized).not.toContain("cartocdn.com");
      }

      const terminal = resolveBasemapProvider(def.id, 999);
      expect(terminal.provider.id).toBe("offline-grid");
      expect(terminal.canFallbackFurther).toBe(false);
    }

    const streetsFallback1 = resolveBasemapProvider("streets", 1);
    expect(streetsFallback1.provider.id).toBe("osm-raster");
    expect(streetsFallback1.isFallback).toBe(true);
    expect(JSON.stringify(streetsFallback1.provider.style)).toContain("tile.openstreetmap.org");
  });

  it("generates an offline coordinate graticule without any external tile URLs", () => {
    const graticule = buildOfflineGraticuleGeoJson([
      [-8.65, 41.13],
      [-8.58, 41.18],
    ]);
    expect(graticule.features.length).toBeGreaterThan(8);
    expect(graticule.features.every((f) => f.geometry.type === "LineString")).toBe(true);

    const style = buildOfflineGridStyle([
      [-8.65, 41.13],
      [-8.58, 41.18],
    ]);
    expect(JSON.stringify(style)).not.toContain("https://");
    expect(getBasemapDefinition("offline").privacyLocalOnly).toBe(true);
  });

  it("adapts overlay palettes across dark, light, and satellite basemaps", () => {
    const darkPalette = getOverlayPalette("dark");
    const lightPalette = getOverlayPalette("light");
    const satPalette = getOverlayPalette("satellite");

    expect(darkPalette.tripLineColor).not.toBe(lightPalette.tripLineColor);
    expect(lightPalette.corridorCasingColor).toBe("#ffffff");
    expect(satPalette.corridorCasingColor).toBe("#090d16");
  });

  it("requires primary basemap source data before clearing the watchdog when reference labels load first", () => {
    const satellite = resolveBasemapProvider("satellite", 0).provider;
    expect(satellite.primarySourceId).toBe("esri-world-imagery");

    // Reference boundary labels loading while imagery tiles stall must NOT clear the watchdog
    expect(
      isPrimaryBasemapSourceLoaded(satellite, {
        sourceId: "esri-boundaries-ref",
        isSourceLoaded: true,
      }),
    ).toBe(false);
    expect(
      isPrimaryBasemapSourceLoaded(satellite, {
        sourceId: "esri-world-imagery",
        isSourceLoaded: false,
      }),
    ).toBe(false);
    expect(
      isPrimaryBasemapSourceLoaded(satellite, {
        sourceId: "esri-world-imagery",
        isSourceLoaded: true,
      }),
    ).toBe(true);

    const darkFallback = resolveBasemapProvider("dark", 1).provider;
    expect(darkFallback.primarySourceId).toBe("esri-dark-base");
    expect(
      isPrimaryBasemapSourceLoaded(darkFallback, {
        sourceId: "esri-dark-ref",
        isSourceLoaded: true,
      }),
    ).toBe(false);
    expect(
      isPrimaryBasemapSourceLoaded(darkFallback, {
        sourceId: "esri-dark-base",
        isSourceLoaded: true,
      }),
    ).toBe(true);
  });
});

describe("Map geometry, curved OD arcs, bounds, and transit layers", () => {
  it("builds distinct curved quadratic Bezier arcs for bidirectional OD pairs", () => {
    const ab = buildCurvedArc([-8.62, 41.15], [-8.6, 41.16], 12);
    const ba = buildCurvedArc([-8.6, 41.16], [-8.62, 41.15], 12);

    expect(ab).toHaveLength(13);
    expect(ab[0]).toEqual([-8.62, 41.15]);
    expect(ab[ab.length - 1]).toEqual([-8.6, 41.16]);

    // Midpoints bow to opposite sides of the straight line
    expect(ab[6]).not.toEqual(ba[6]);
  });

  it("unwraps dateline-crossing corridors and splits cleanly at the antimeridian", () => {
    const unwrapped = buildCurvedArc([-179, 60], [179, 60], 16);
    for (const [, lat] of unwrapped) {
      expect(lat).toBeGreaterThanOrEqual(-85);
      expect(lat).toBeLessThanOrEqual(85);
      expect(Math.abs(lat - 60)).toBeLessThan(2);
    }

    const parts = splitArcAtAntimeridian(unwrapped);
    expect(parts.length).toBe(2);
    for (const segment of parts) {
      for (const [lon, lat] of segment) {
        expect(lon).toBeGreaterThanOrEqual(-180);
        expect(lon).toBeLessThanOrEqual(180);
        expect(lat).toBeGreaterThanOrEqual(-85);
        expect(lat).toBeLessThanOrEqual(85);
      }
    }

    const fc = buildCorridorsGeoJson({
      corridors: [
        {
          from_cell: "a",
          to_cell: "b",
          from_center: [-179, 60],
          to_center: [179, 60],
          traversals: 5,
          unique_trips: 5,
        },
      ],
    } as AnalysisReport);
    expect(fc.features[0].geometry.type).toBe("MultiLineString");
  });

  it("validates geographic latitudes through +/-90 and clamps Mercator bounds to +/-85", () => {
    const polarBounds = normalizeBounds(0, 84, 1, 86);
    expect(polarBounds).toEqual([
      [0, 84],
      [1, 85],
    ]);

    const southPolar = normalizeBounds(-2, -89.5, -1, -88);
    expect(southPolar).not.toBeNull();
    expect(southPolar![0][1]).toBe(-85);
    expect(southPolar![1][1]).toBeGreaterThan(-85);
    expect(southPolar![1][1]).toBeLessThanOrEqual(85);

    expect(normalizeBounds(0, 91, 1, 80)).toBeNull();
  });

  it("filters invalid coordinates and pads single-point bounds safely", () => {
    const padded = normalizeBounds(-71.06, 42.35, -71.06, 42.35);
    expect(padded).not.toBeNull();
    expect(padded![1][0] - padded![0][0]).toBeGreaterThan(0.01);

    const computed = computeBoundsFromPoints([
      [Number.NaN, 42.35],
      [999, 10],
      [-71.09, 42.35],
      [-71.05, 42.37],
    ]);
    expect(computed).toEqual([
      [-71.09, 42.35],
      [-71.05, 42.37],
    ]);
    expect(boundsKey(computed)).toBe("-71.09000,42.35000,-71.05000,42.37000");
  });

  it("normalizes empty and duplicate transit vehicle entity_ids into unique selection keys", () => {
    const raw = [
      { entity_id: "", latitude: 42.35, longitude: -71.06, route_id: "Red" },
      { entity_id: "dup", latitude: 42.36, longitude: -71.07, route_id: "Orange" },
      { entity_id: "dup", latitude: 42.37, longitude: -71.08, route_id: "Green-B" },
    ];
    const indexed = normalizeTransitVehicles(raw);
    const keys = indexed.map((v) => v.selectionKey);
    expect(keys.every((k) => k.length > 0)).toBe(true);
    expect(new Set(keys).size).toBe(3);

    const fc = buildTransitVehiclesGeoJson(indexed, keys[2]);
    expect(fc.features).toHaveLength(3);
    expect(fc.features[2].properties?.selection_key).toBe(keys[2]);
    expect(fc.features[2].properties?.selected).toBe(1);
    expect(fc.features[1].properties?.selected).toBe(0);
  });

  it("converts corridors to curved LineStrings and maps transit vehicles with route accents", () => {
    const fakeReport = {
      corridors: [
        {
          from_cell: "883920000000001",
          to_cell: "883920000000002",
          from_center: [-8.62, 41.15] as [number, number],
          to_center: [-8.6, 41.16] as [number, number],
          traversals: 14,
          unique_trips: 9,
          mean_speed_kmh: 28.4,
        },
      ],
    } as AnalysisReport;

    const corridorsFc = buildCorridorsGeoJson(fakeReport);
    expect(corridorsFc.features).toHaveLength(1);
    const geom = corridorsFc.features[0].geometry as GeoJSON.LineString;
    expect(geom.coordinates.length).toBeGreaterThan(10);

    const vehiclesBounds = computeVehiclesBounds(OFFLINE_GTFS_RT_SNAPSHOT.vehicles);
    expect(vehiclesBounds).not.toBeNull();

    const indexed = normalizeTransitVehicles(OFFLINE_GTFS_RT_SNAPSHOT.vehicles);
    const vehiclesFc = buildTransitVehiclesGeoJson(indexed, indexed[0].selectionKey);
    expect(vehiclesFc.features).toHaveLength(indexed.length);
    expect(vehiclesFc.features[0].properties?.selected).toBe(1);
    expect(routeAccentColor("Red")).toBe("#ef4444");
    expect(routeAccentColor("Green-C")).toBe("#22c55e");
    expect(routeAccentColor("Orange")).toBe("#f97316");
    expect(routeAccentColor("A")).toBe("#3b82f6");
  });

  it("trims distant regional outliers when auto-fitting large transit fleets", () => {
    const urbanCluster = Array.from({ length: 18 }, (_, i) => ({
      entity_id: `bus-${i}`,
      latitude: 42.34 + i * 0.002,
      longitude: -71.09 + i * 0.002,
    }));
    const withOutliers = [
      ...urbanCluster,
      { entity_id: "far-west", latitude: 42.58, longitude: -71.81 },
      { entity_id: "far-south", latitude: 41.82, longitude: -71.41 },
    ];

    const bounds = computeVehiclesBounds(withOutliers);
    expect(bounds).not.toBeNull();
    // Outliers sit outside [-71.2, -71.0] x [42.3, 42.4], so trimmed bounds stay focused on Boston core
    expect(bounds![0][0]).toBeGreaterThan(-71.2);
    expect(bounds![1][0]).toBeLessThan(-71.0);
    expect(bounds![0][1]).toBeGreaterThan(42.3);
    expect(bounds![1][1]).toBeLessThan(42.42);
  });

  it("scopes custom-feed online tile consent strictly to the exact authorized URL", () => {
    const feedA = "https://transit.example.com/feed-a.pb";
    const feedB = "https://transit.example.com/feed-b.pb";

    expect(isCustomFeedAuthorized(null, feedA)).toBe(false);
    expect(isCustomFeedAuthorized(feedA, "")).toBe(false);
    expect(isCustomFeedAuthorized(feedA, feedA)).toBe(true);
    expect(isCustomFeedAuthorized(feedA, `  ${feedA}  `)).toBe(true);
    expect(isCustomFeedAuthorized(feedA, feedB)).toBe(false);
  });
});
