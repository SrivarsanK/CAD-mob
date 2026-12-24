"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { AnalysisReport, ClosureImpactReport, ClosureZone } from "@/lib/wasm/types";

export type DrawMode = "idle" | "bbox" | "polygon";
export type BasemapMode = "carto" | "offline";

export interface LayerVisibility {
  trips: boolean;
  hotspots: boolean;
  corridors: boolean;
  stays: boolean;
  detours: boolean;
}

interface MapLibreViewportProps {
  report: AnalysisReport | null;
  closureImpact: ClosureImpactReport | null;
  layers: LayerVisibility;
  basemapMode: BasemapMode;
  drawMode: DrawMode;
  drawSessionId: number;
  onCompleteClosure: (zone: ClosureZone) => void;
  onCancelDraw: () => void;
}

const DARK_RASTER_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    "carto-dark": {
      type: "raster",
      tiles: [
        "https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
        "https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
        "https://c.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
      ],
      tileSize: 256,
      attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
    },
  },
  layers: [
    {
      id: "carto-dark-layer",
      type: "raster",
      source: "carto-dark",
      minzoom: 0,
      maxzoom: 19,
    },
  ],
};

function emptyFc(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

function buildHotspotsGeoJson(report: AnalysisReport | null): GeoJSON.FeatureCollection {
  if (!report) return emptyFc();
  return {
    type: "FeatureCollection",
    features: report.hotspots.map((cell) => ({
      type: "Feature",
      properties: {
        cell_id: cell.cell_id,
        density_score: cell.density_score,
        point_count: cell.point_count,
        trip_count: cell.trip_count,
        stay_count: cell.stay_count,
      },
      geometry: {
        type: "Polygon",
        coordinates: [cell.boundary],
      },
    })),
  };
}

function buildCorridorsGeoJson(report: AnalysisReport | null): GeoJSON.FeatureCollection {
  if (!report) return emptyFc();
  const maxTrav = Math.max(...report.corridors.map((c) => c.traversals), 1);
  return {
    type: "FeatureCollection",
    features: report.corridors.map((c) => ({
      type: "Feature",
      properties: {
        from_cell: c.from_cell,
        to_cell: c.to_cell,
        traversals: c.traversals,
        weight: Math.max(1.5, (c.traversals / maxTrav) * 6),
      },
      geometry: {
        type: "LineString",
        coordinates: [c.from_center, c.to_center],
      },
    })),
  };
}

function buildTripsGeoJson(
  report: AnalysisReport | null,
  closureImpact: ClosureImpactReport | null,
): GeoJSON.FeatureCollection {
  if (!report) return emptyFc();
  const affectedSet = new Set(closureImpact?.affected_trip_ids ?? []);
  return {
    type: "FeatureCollection",
    features: report.trips.map((trip) => ({
      type: "Feature",
      properties: {
        id: trip.id,
        distance_km: trip.distance_km,
        affected: affectedSet.has(trip.id) ? 1 : 0,
      },
      geometry: {
        type: "LineString",
        coordinates: trip.coordinates,
      },
    })),
  };
}

function buildStaysGeoJson(report: AnalysisReport | null): GeoJSON.FeatureCollection {
  if (!report) return emptyFc();
  return {
    type: "FeatureCollection",
    features: report.stay_points.map((s) => ({
      type: "Feature",
      properties: {
        trip_id: s.trip_id,
        duration_secs: s.duration_secs,
        point_count: s.point_count,
        cell_id: s.cell_id,
      },
      geometry: {
        type: "Point",
        coordinates: [s.lon, s.lat],
      },
    })),
  };
}

function buildClosureGeoJson(closureImpact: ClosureImpactReport | null): GeoJSON.FeatureCollection {
  if (!closureImpact || closureImpact.zone_polygon.length < 4) return emptyFc();
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          affected_trips: closureImpact.affected_trips,
        },
        geometry: {
          type: "Polygon",
          coordinates: [closureImpact.zone_polygon],
        },
      },
    ],
  };
}

function buildDetoursGeoJson(closureImpact: ClosureImpactReport | null): GeoJSON.FeatureCollection {
  if (!closureImpact) return emptyFc();
  return {
    type: "FeatureCollection",
    features: closureImpact.detoured_trips.map((t) => ({
      type: "Feature",
      properties: {
        id: t.id,
        detour_delta_km: t.detour_delta_km,
      },
      geometry: {
        type: "LineString",
        coordinates: t.detoured_coordinates,
      },
    })),
  };
}

function buildDraftGeoJson(points: [number, number][], mode: DrawMode): GeoJSON.FeatureCollection {
  if (points.length === 0 || mode === "idle") return emptyFc();
  const features: GeoJSON.Feature[] = points.map((pt, i) => ({
    type: "Feature",
    properties: { idx: i },
    geometry: { type: "Point", coordinates: pt },
  }));

  if (mode === "polygon" && points.length >= 2) {
    features.push({
      type: "Feature",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: points.length >= 3 ? [...points, points[0]] : points,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

export default function MapLibreViewport({
  report,
  closureImpact,
  layers,
  basemapMode,
  drawMode,
  drawSessionId,
  onCompleteClosure,
  onCancelDraw,
}: MapLibreViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [draftState, setDraftState] = useState<{
    sessionId: number;
    mode: DrawMode;
    points: [number, number][];
  }>({ sessionId: 0, mode: "idle", points: [] });
  const draftPoints = useMemo(
    () =>
      drawMode === "idle" ||
      draftState.mode !== drawMode ||
      draftState.sessionId !== drawSessionId
        ? []
        : draftState.points,
    [drawMode, drawSessionId, draftState],
  );
  const drawModeRef = useRef<DrawMode>(drawMode);
  const drawSessionRef = useRef<number>(drawSessionId);
  const draftPointsRef = useRef<[number, number][]>(draftPoints);
  const onCompleteRef = useRef(onCompleteClosure);

  useEffect(() => {
    drawModeRef.current = drawMode;
    drawSessionRef.current = drawSessionId;
  }, [drawMode, drawSessionId]);

  useEffect(() => {
    draftPointsRef.current = draftPoints;
  }, [draftPoints]);

  useEffect(() => {
    onCompleteRef.current = onCompleteClosure;
  }, [onCompleteClosure]);

  // Initialize MapLibre GL once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: DARK_RASTER_STYLE,
      center: [-8.615, 41.152],
      zoom: 12.2,
      attributionControl: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");

    map.on("load", () => {
      map.addSource("hotspots", { type: "geojson", data: emptyFc() });
      map.addSource("corridors", { type: "geojson", data: emptyFc() });
      map.addSource("trips", { type: "geojson", data: emptyFc() });
      map.addSource("stays", { type: "geojson", data: emptyFc() });
      map.addSource("closure-zone", { type: "geojson", data: emptyFc() });
      map.addSource("detours", { type: "geojson", data: emptyFc() });
      map.addSource("draft-draw", { type: "geojson", data: emptyFc() });

      // 1. H3 Hotspots fill & outline
      map.addLayer({
        id: "hotspots-fill",
        type: "fill",
        source: "hotspots",
        paint: {
          "fill-color": [
            "interpolate",
            ["linear"],
            ["get", "density_score"],
            0,
            "#1e1b4b",
            35,
            "#4c1d95",
            70,
            "#6d4aff",
            100,
            "#38bdf8",
          ],
          "fill-opacity": 0.34,
        },
      });
      map.addLayer({
        id: "hotspots-line",
        type: "line",
        source: "hotspots",
        paint: {
          "line-color": "#a78bfa",
          "line-width": 1,
          "line-opacity": 0.45,
        },
      });

      // 2. Corridor flows
      map.addLayer({
        id: "corridors-line",
        type: "line",
        source: "corridors",
        paint: {
          "line-color": "#22d3ee",
          "line-width": ["get", "weight"],
          "line-opacity": 0.6,
        },
      });

      // 3. Trajectories (unaffected vs closure-affected)
      map.addLayer({
        id: "trips-line",
        type: "line",
        source: "trips",
        paint: {
          "line-color": [
            "case",
            ["==", ["get", "affected"], 1],
            "#fb7185",
            "#818cf8",
          ],
          "line-width": [
            "case",
            ["==", ["get", "affected"], 1],
            2.4,
            1.6,
          ],
          "line-opacity": [
            "case",
            ["==", ["get", "affected"], 1],
            0.82,
            0.48,
          ],
        },
      });

      // 4. Detoured trajectories
      map.addLayer({
        id: "detours-line",
        type: "line",
        source: "detours",
        paint: {
          "line-color": "#34d399",
          "line-width": 2.6,
          "line-dasharray": [2, 1.2],
          "line-opacity": 0.92,
        },
      });

      // 5. Stay points
      map.addLayer({
        id: "stays-circle",
        type: "circle",
        source: "stays",
        paint: {
          "circle-radius": 5,
          "circle-color": "#fbbf24",
          "circle-stroke-color": "#0a0b0f",
          "circle-stroke-width": 1.5,
          "circle-opacity": 0.92,
        },
      });

      // 6. Closure zone polygon
      map.addLayer({
        id: "closure-fill",
        type: "fill",
        source: "closure-zone",
        paint: {
          "fill-color": "#ef4444",
          "fill-opacity": 0.28,
        },
      });
      map.addLayer({
        id: "closure-outline",
        type: "line",
        source: "closure-zone",
        paint: {
          "line-color": "#f87171",
          "line-width": 2.5,
          "line-dasharray": [3, 2],
        },
      });

      // 7. Draft draw vertices & outline
      map.addLayer({
        id: "draft-line",
        type: "line",
        source: "draft-draw",
        filter: ["==", ["geometry-type"], "LineString"],
        paint: {
          "line-color": "#f97316",
          "line-width": 2,
          "line-dasharray": [2, 2],
        },
      });
      map.addLayer({
        id: "draft-points",
        type: "circle",
        source: "draft-draw",
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": 6,
          "circle-color": "#f97316",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });

      // Stay-point popup on click when idle
      map.on("click", "stays-circle", (ev: maplibregl.MapLayerMouseEvent) => {
        if (drawModeRef.current !== "idle") return;
        const feature = ev.features?.[0];
        if (!feature || feature.geometry.type !== "Point") return;
        const props = feature.properties as Record<string, string | number>;
        const coords = feature.geometry.coordinates as [number, number];
        const popupEl = document.createElement("div");
        popupEl.innerHTML = "";
        const title = document.createElement("div");
        title.className = "font-semibold text-amber-300 mb-1";
        title.textContent = `Stay-Point (${String(props.trip_id ?? "")})`;
        const detail = document.createElement("div");
        detail.className = "font-mono text-[11px] text-slate-300";
        detail.textContent = `Dwell: ${String(props.duration_secs ?? 0)}s | Points: ${String(props.point_count ?? 0)}`;
        const cell = document.createElement("div");
        cell.className = "font-mono text-[10px] text-slate-400 mt-0.5";
        cell.textContent = `H3: ${String(props.cell_id ?? "")}`;
        popupEl.append(title, detail, cell);
        new maplibregl.Popup({ closeButton: false }).setLngLat(coords).setDOMContent(popupEl).addTo(map);
      });

      // Interactive closure zone drawing
      map.on("click", (ev: maplibregl.MapMouseEvent) => {
        const mode = drawModeRef.current;
        if (mode === "idle") return;
        const pt: [number, number] = [
          Number(ev.lngLat.lng.toFixed(6)),
          Number(ev.lngLat.lat.toFixed(6)),
        ];

        if (mode === "bbox") {
          const prev = draftPointsRef.current;
          const sid = drawSessionRef.current;
          if (prev.length === 0) {
            setDraftState({ sessionId: sid, mode: "bbox", points: [pt] });
          } else {
            const first = prev[0];
            const min_lon = Math.min(first[0], pt[0]);
            const max_lon = Math.max(first[0], pt[0]);
            const min_lat = Math.min(first[1], pt[1]);
            const max_lat = Math.max(first[1], pt[1]);
            setDraftState({ sessionId: sid, mode: "idle", points: [] });
            if (max_lon - min_lon > 1e-5 && max_lat - min_lat > 1e-5) {
              onCompleteRef.current({ kind: "bbox", min_lon, min_lat, max_lon, max_lat });
            }
          }
        } else if (mode === "polygon") {
          const sid = drawSessionRef.current;
          setDraftState((prev) => ({
            sessionId: sid,
            mode: "polygon",
            points: prev.mode === "polygon" && prev.sessionId === sid ? [...prev.points, pt] : [pt],
          }));
        }
      });

      setMapReady(true);
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Update map cursor for draw mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = drawMode === "idle" ? "" : "crosshair";
  }, [drawMode]);

  // Sync analysis GeoJSON sources + fit bounds
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    (map.getSource("hotspots") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildHotspotsGeoJson(report),
    );
    (map.getSource("corridors") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildCorridorsGeoJson(report),
    );
    (map.getSource("trips") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildTripsGeoJson(report, closureImpact),
    );
    (map.getSource("stays") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildStaysGeoJson(report),
    );

    const layerExists = Boolean(map.getLayer("carto-dark-layer"));
    const wasHidden =
      layerExists && map.getLayoutProperty("carto-dark-layer", "visibility") === "none";

    // When entering private offline mode, hide CARTO immediately before moving the camera.
    if (basemapMode === "offline" && layerExists) {
      map.setLayoutProperty("carto-dark-layer", "visibility", "none");
    }

    if (report) {
      const { min_lon, min_lat, max_lon, max_lat } = report.bounds;
      if (
        Number.isFinite(min_lon) &&
        Number.isFinite(min_lat) &&
        Number.isFinite(max_lon) &&
        Number.isFinite(max_lat)
      ) {
        const lonPad = max_lon - min_lon < 1e-5 ? 0.004 : 0;
        const latPad = max_lat - min_lat < 1e-5 ? 0.004 : 0;
        // When transitioning from private offline canvas back to CARTO tiles, jump synchronously
        // to the public sample bounds BEFORE showing CARTO so no tiles are requested for the private viewport.
        map.fitBounds(
          [
            [Math.max(-180, min_lon - lonPad), Math.max(-85, min_lat - latPad)],
            [Math.min(180, max_lon + lonPad), Math.min(85, max_lat + latPad)],
          ],
          { padding: 52, duration: wasHidden && basemapMode === "carto" ? 0 : 550, maxZoom: 15 },
        );
      }
    }

    if (basemapMode === "carto" && layerExists) {
      map.setLayoutProperty("carto-dark-layer", "visibility", "visible");
    }
  }, [report, closureImpact, basemapMode, mapReady]);

  // Sync closure & detour sources
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    (map.getSource("closure-zone") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildClosureGeoJson(closureImpact),
    );
    (map.getSource("detours") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildDetoursGeoJson(closureImpact),
    );
  }, [closureImpact, mapReady]);

  // Sync draft drawing overlay
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    (map.getSource("draft-draw") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildDraftGeoJson(draftPoints, drawMode),
    );
  }, [draftPoints, drawMode, mapReady]);

  // Sync layer visibility toggles
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
      }
    };
    setVis("trips-line", layers.trips);
    setVis("hotspots-fill", layers.hotspots);
    setVis("hotspots-line", layers.hotspots);
    setVis("corridors-line", layers.corridors);
    setVis("stays-circle", layers.stays);
    setVis("detours-line", layers.detours);
  }, [layers, mapReady]);

  const finishPolygon = () => {
    if (draftPoints.length >= 3) {
      const ring = [...draftPoints];
      setDraftState({ sessionId: drawSessionId, mode: "idle", points: [] });
      onCompleteClosure({ kind: "polygon", ring });
    }
  };

  return (
    <div className="relative w-full h-full min-h-[480px] rounded-2xl overflow-hidden border border-white/10 bg-[#0b0d14]">
      <div ref={containerRef} className="w-full h-full min-h-[480px]" />

      {/* Draw mode banner */}
      {drawMode !== "idle" && (
        <div className="absolute top-4 left-4 right-4 z-10 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-black/85 backdrop-blur-md border border-orange-500/40 text-xs">
          <div className="text-orange-200 font-medium">
            {drawMode === "bbox"
              ? draftPoints.length === 0
                ? "Click first corner of closure bounding box on the map"
                : "Click opposite corner to run Rust WASM closure impact"
              : `Click polygon vertices on the map (${draftPoints.length} selected; minimum 3)`}
          </div>
          <div className="flex items-center gap-2">
            {drawMode === "polygon" && (
              <button
                type="button"
                onClick={finishPolygon}
                disabled={draftPoints.length < 3}
                className="px-3 py-1 rounded-lg bg-orange-500 text-white font-semibold disabled:opacity-40 hover:bg-orange-400 transition-colors"
              >
                Apply Polygon ({draftPoints.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setDraftState({ sessionId: drawSessionId, mode: "idle", points: [] });
                onCancelDraw();
              }}
              className="px-2.5 py-1 rounded-lg bg-white/10 text-slate-200 hover:bg-white/20 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Map legend */}
      <div className="absolute bottom-3 left-10 z-10 hidden sm:flex items-center gap-3 px-3 py-1.5 rounded-lg bg-black/75 backdrop-blur-md border border-white/10 text-[10px] font-mono text-slate-300">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-0.5 bg-indigo-400" />
          Trips
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-claude-accent/60 border border-violet-300/60" />
          H3 Hotspots
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-0.5 bg-cyan-400" />
          Corridors
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-amber-400" />
          Stays
        </span>
        {closureImpact && (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-red-500/50 border border-red-400" />
              Closure
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-emerald-400" />
              Detours
            </span>
          </>
        )}
      </div>
    </div>
  );
}
