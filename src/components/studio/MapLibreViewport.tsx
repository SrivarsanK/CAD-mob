"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import {
  BasemapSwitcher,
  MapCameraControls,
  MapLegendShell,
  MapStatusPill,
  MapWebGLFallback,
} from "@/components/map/MapHudControls";
import { useResilientMap } from "@/components/map/useResilientMap";
import { type BasemapId, getOverlayPalette } from "@/lib/map/basemaps";
import {
  boundsKey,
  buildClosureGeoJson,
  buildCorridorsGeoJson,
  buildDetoursGeoJson,
  buildDraftGeoJson,
  buildHotspotsGeoJson,
  buildStaysGeoJson,
  buildTripsGeoJson,
  computeReportBounds,
  type DrawMode,
  emptyFeatureCollection,
} from "@/lib/map/geometry";
import type { AnalysisReport, ClosureImpactReport, ClosureZone } from "@/lib/wasm/types";

export type { DrawMode };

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
  basemapId: BasemapId;
  ownershipEpoch?: number;
  onBasemapChange: (id: BasemapId) => void;
  onResolvedProviderChange?: (providerName: string, isFallback: boolean) => void;
  drawMode: DrawMode;
  drawSessionId: number;
  onCompleteClosure: (zone: ClosureZone) => void;
  onCancelDraw: () => void;
}

const STUDIO_INTERACTIVE_LAYERS = ["stays-circle", "corridors-line", "hotspots-fill"] as const;

function registerStudioLayers(map: maplibregl.Map, basemapId: BasemapId): void {
  const palette = getOverlayPalette(basemapId);

  const ensureSource = (id: string) => {
    if (!map.getSource(id)) {
      map.addSource(id, { type: "geojson", data: emptyFeatureCollection() });
    }
  };

  ensureSource("hotspots");
  ensureSource("corridors");
  ensureSource("trips");
  ensureSource("stays");
  ensureSource("closure-zone");
  ensureSource("detours");
  ensureSource("draft-draw");

  if (!map.getLayer("hotspots-fill")) {
    map.addLayer({
      id: "hotspots-fill",
      type: "fill",
      source: "hotspots",
      paint: {
        "fill-color": [
          "interpolate",
          ["linear"],
          ["get", "density_score"],
          ...palette.hotspotFillStops,
        ],
        "fill-opacity": palette.hotspotFillOpacity,
      },
    });
  }

  if (!map.getLayer("hotspots-line")) {
    map.addLayer({
      id: "hotspots-line",
      type: "line",
      source: "hotspots",
      paint: {
        "line-color": palette.hotspotLineColor,
        "line-width": 1.15,
        "line-opacity": palette.hotspotLineOpacity,
      },
    });
  }

  if (!map.getLayer("trips-casing")) {
    map.addLayer({
      id: "trips-casing",
      type: "line",
      source: "trips",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": palette.tripCasingColor,
        "line-width": ["case", ["==", ["get", "affected"], 1], 4.2, 3],
        "line-opacity": palette.tripCasingOpacity,
      },
    });
  }

  if (!map.getLayer("trips-line")) {
    map.addLayer({
      id: "trips-line",
      type: "line",
      source: "trips",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": [
          "case",
          ["==", ["get", "affected"], 1],
          palette.tripAffectedColor,
          palette.tripLineColor,
        ],
        "line-width": ["case", ["==", ["get", "affected"], 1], 2.6, 1.75],
        "line-opacity": [
          "case",
          ["==", ["get", "affected"], 1],
          palette.tripAffectedOpacity,
          palette.tripLineOpacity,
        ],
      },
    });
  }

  if (!map.getLayer("corridors-casing")) {
    map.addLayer({
      id: "corridors-casing",
      type: "line",
      source: "corridors",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": palette.corridorCasingColor,
        "line-width": ["+", ["get", "weight"], 2.2],
        "line-opacity": palette.corridorCasingOpacity,
      },
    });
  }

  if (!map.getLayer("corridors-line")) {
    map.addLayer({
      id: "corridors-line",
      type: "line",
      source: "corridors",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": palette.corridorLineColor,
        "line-width": ["get", "weight"],
        "line-opacity": palette.corridorLineOpacity,
      },
    });
  }

  if (!map.getLayer("detours-line")) {
    map.addLayer({
      id: "detours-line",
      type: "line",
      source: "detours",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": palette.detourLineColor,
        "line-width": 2.8,
        "line-dasharray": [2.2, 1.4],
        "line-opacity": 0.94,
      },
    });
  }

  if (!map.getLayer("stays-circle")) {
    map.addLayer({
      id: "stays-circle",
      type: "circle",
      source: "stays",
      paint: {
        "circle-radius": 5.5,
        "circle-color": palette.stayFillColor,
        "circle-stroke-color": palette.stayStrokeColor,
        "circle-stroke-width": 1.8,
        "circle-opacity": 0.95,
      },
    });
  }

  if (!map.getLayer("closure-fill")) {
    map.addLayer({
      id: "closure-fill",
      type: "fill",
      source: "closure-zone",
      paint: {
        "fill-color": palette.closureFillColor,
        "fill-opacity": palette.closureFillOpacity,
      },
    });
  }

  if (!map.getLayer("closure-outline")) {
    map.addLayer({
      id: "closure-outline",
      type: "line",
      source: "closure-zone",
      paint: {
        "line-color": palette.closureOutlineColor,
        "line-width": 2.6,
        "line-dasharray": [3, 2],
      },
    });
  }

  if (!map.getLayer("draft-line")) {
    map.addLayer({
      id: "draft-line",
      type: "line",
      source: "draft-draw",
      filter: ["==", ["geometry-type"], "LineString"],
      paint: {
        "line-color": palette.draftColor,
        "line-width": 2.2,
        "line-dasharray": [2, 2],
      },
    });
  }

  if (!map.getLayer("draft-points")) {
    map.addLayer({
      id: "draft-points",
      type: "circle",
      source: "draft-draw",
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": 6,
        "circle-color": palette.draftColor,
        "circle-stroke-color": palette.draftPointStroke,
        "circle-stroke-width": 2,
      },
    });
  }
}

export default function MapLibreViewport({
  report,
  closureImpact,
  layers,
  basemapId,
  ownershipEpoch = 0,
  onBasemapChange,
  onResolvedProviderChange,
  drawMode,
  drawSessionId,
  onCompleteClosure,
  onCancelDraw,
}: MapLibreViewportProps) {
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

  const reportBounds = useMemo(() => computeReportBounds(report), [report]);
  const currentBoundsKey = useMemo(() => boundsKey(reportBounds), [reportBounds]);
  const lastFittedBoundsKeyRef = useRef<string>("");

  const drawModeRef = useRef<DrawMode>(drawMode);
  const drawSessionRef = useRef<number>(drawSessionId);
  const draftPointsRef = useRef<[number, number][]>(draftPoints);
  const onCompleteRef = useRef(onCompleteClosure);
  const activePopupRef = useRef<maplibregl.Popup | null>(null);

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

  const handleStyleReady = useCallback((map: maplibregl.Map, activeBasemap: BasemapId) => {
    registerStudioLayers(map, activeBasemap);
  }, []);

  const {
    containerRef,
    mapRef,
    styleRevision,
    isStyleSynced,
    isLoadingStyle,
    webglUnavailable,
    resolved,
    zoomIn,
    zoomOut,
    fitData,
    resetView,
  } = useResilientMap({
    basemapId,
    initialCenter: [-8.615, 41.152],
    initialZoom: 12.2,
    dataBounds: reportBounds,
    ownershipEpoch,
    onStyleReady: handleStyleReady,
  });

  useEffect(() => {
    onResolvedProviderChange?.(resolved.provider.name, resolved.isFallback);
  }, [onResolvedProviderChange, resolved.provider.name, resolved.isFallback]);

  // Attach interactive click popups and draw-mode handlers once map instance exists
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleRevision === 0) return;

    const showPopup = (lngLat: maplibregl.LngLatLike, titleText: string, lines: string[], accentClass: string) => {
      activePopupRef.current?.remove();
      const popupEl = document.createElement("div");
      const title = document.createElement("div");
      title.className = `font-semibold ${accentClass} mb-1`;
      title.textContent = titleText;
      popupEl.append(title);
      for (const line of lines) {
        const row = document.createElement("div");
        row.className = "font-mono text-[11px] text-slate-300";
        row.textContent = line;
        popupEl.append(row);
      }
      activePopupRef.current = new maplibregl.Popup({ closeButton: false, maxWidth: "260px" })
        .setLngLat(lngLat)
        .setDOMContent(popupEl)
        .addTo(map);
    };

    const handleMapClick = (ev: maplibregl.MapMouseEvent) => {
      const mode = drawModeRef.current;

      if (mode !== "idle") {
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
        return;
      }

      const presentLayers = STUDIO_INTERACTIVE_LAYERS.filter((id) => Boolean(map.getLayer(id)));
      if (presentLayers.length === 0) return;

      const features = map.queryRenderedFeatures(ev.point, { layers: presentLayers });
      const top = features[0];
      if (!top) return;
      const props = (top.properties ?? {}) as Record<string, string | number | null>;

      if (top.layer.id === "stays-circle" && top.geometry.type === "Point") {
        showPopup(
          top.geometry.coordinates as [number, number],
          `Stay-Point (${String(props.trip_id ?? "")})`,
          [
            `Dwell: ${String(props.duration_secs ?? 0)}s | Points: ${String(props.point_count ?? 0)}`,
            `H3: ${String(props.cell_id ?? "")}`,
          ],
          "text-amber-300",
        );
      } else if (top.layer.id === "corridors-line") {
        const speedPart =
          props.mean_speed_kmh !== null && props.mean_speed_kmh !== undefined
            ? ` | Avg ${Number(props.mean_speed_kmh).toFixed(1)} km/h`
            : "";
        showPopup(
          ev.lngLat,
          "OD Corridor Flow",
          [
            `${String(props.from_cell ?? "").slice(-6)} -> ${String(props.to_cell ?? "").slice(-6)}`,
            `${String(props.traversals ?? 0)} traversals | ${String(props.unique_trips ?? 0)} trips${speedPart}`,
          ],
          "text-cyan-300",
        );
      } else if (top.layer.id === "hotspots-fill") {
        showPopup(
          ev.lngLat,
          `H3 Hotspot ${String(props.cell_id ?? "").slice(-7)}`,
          [
            `Density Score: ${Number(props.density_score ?? 0).toFixed(1)}`,
            `${String(props.trip_count ?? 0)} trips | ${String(props.point_count ?? 0)} pts | ${String(props.stay_count ?? 0)} stays`,
          ],
          "text-violet-300",
        );
      }
    };

    const handleMouseMove = (ev: maplibregl.MapMouseEvent) => {
      if (drawModeRef.current !== "idle") {
        map.getCanvas().style.cursor = "crosshair";
        return;
      }
      const presentLayers = STUDIO_INTERACTIVE_LAYERS.filter((id) => Boolean(map.getLayer(id)));
      if (presentLayers.length === 0) return;
      const hits = map.queryRenderedFeatures(ev.point, { layers: presentLayers });
      map.getCanvas().style.cursor = hits.length > 0 ? "pointer" : "";
    };

    map.on("click", handleMapClick);
    map.on("mousemove", handleMouseMove);
    return () => {
      map.off("click", handleMapClick);
      map.off("mousemove", handleMouseMove);
    };
  }, [mapRef, styleRevision]);

  // Dispose active studio popup only on unmount
  useEffect(() => {
    return () => {
      activePopupRef.current?.remove();
      activePopupRef.current = null;
    };
  }, []);

  // Update cursor immediately when toggling draw mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = drawMode === "idle" ? "" : "crosshair";
  }, [drawMode, mapRef]);

  // Sync GeoJSON sources whenever data or style changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleRevision === 0) return;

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
    (map.getSource("closure-zone") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildClosureGeoJson(closureImpact),
    );
    (map.getSource("detours") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildDetoursGeoJson(closureImpact),
    );
  }, [report, closureImpact, mapRef, styleRevision]);

  // Smooth auto-fitBounds ONLY when loaded dataset bounds or dataset ownership change AND
  // the target basemap style is active (prevents refitting on ordinary basemap switches while
  // ensuring newly owned datasets with matching bounds still fit after an ownership camera snap).
  useEffect(() => {
    if (styleRevision === 0 || !isStyleSynced || !currentBoundsKey) return;
    const fitToken = `${ownershipEpoch}:${currentBoundsKey}`;
    if (lastFittedBoundsKeyRef.current === fitToken) return;
    const isInitialFit = lastFittedBoundsKeyRef.current === "";
    lastFittedBoundsKeyRef.current = fitToken;
    fitData(isInitialFit ? 0 : 600);
  }, [currentBoundsKey, fitData, isStyleSynced, ownershipEpoch, styleRevision]);

  // Sync draft drawing vertices
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleRevision === 0) return;
    (map.getSource("draft-draw") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildDraftGeoJson(draftPoints, drawMode),
    );
  }, [draftPoints, drawMode, mapRef, styleRevision]);

  // Sync layer visibility toggles
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleRevision === 0) return;
    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
      }
    };
    setVis("trips-casing", layers.trips);
    setVis("trips-line", layers.trips);
    setVis("hotspots-fill", layers.hotspots);
    setVis("hotspots-line", layers.hotspots);
    setVis("corridors-casing", layers.corridors);
    setVis("corridors-line", layers.corridors);
    setVis("stays-circle", layers.stays);
    setVis("detours-line", layers.detours);
  }, [layers, mapRef, styleRevision]);

  const finishPolygon = () => {
    if (draftPoints.length >= 3) {
      const ring = [...draftPoints];
      setDraftState({ sessionId: drawSessionId, mode: "idle", points: [] });
      onCompleteClosure({ kind: "polygon", ring });
    }
  };

  if (webglUnavailable) {
    return (
      <MapWebGLFallback
        title="WebGL Context Unavailable"
        detail="Your browser disabled hardware/software WebGL acceleration, so MapLibre GL cannot render the interactive map canvas. All Rust WASM trajectory metrics, OD matrices, and CSV/GeoJSON exports remain fully available in the inspector panel."
      />
    );
  }

  const tone = resolved.definition.tone;
  const palette = getOverlayPalette(basemapId);

  return (
    <div className="relative w-full h-[480px] lg:h-[520px] rounded-2xl overflow-hidden border border-white/10 bg-[#090c14]">
      <div ref={containerRef} className="w-full h-full" />

      {/* Top-Left: Basemap Switcher + Fallback/Loading Status */}
      <div className="absolute top-3 left-3 z-10 flex flex-col items-start gap-2 pointer-events-none">
        <div className="pointer-events-auto">
          <BasemapSwitcher activeBasemap={basemapId} tone={tone} onSelect={onBasemapChange} />
        </div>
        <MapStatusPill
          tone={tone}
          basemapId={basemapId}
          providerName={resolved.provider.name}
          isFallback={resolved.isFallback}
          isLoadingStyle={isLoadingStyle}
        />
      </div>

      {/* Top-Right: Zoom / Fit-to-Data / Reset Controls */}
      <div className="absolute top-3 right-3 z-10">
        <MapCameraControls
          tone={tone}
          canFitData={Boolean(reportBounds)}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onFitData={() => fitData(500)}
          onResetView={resetView}
        />
      </div>

      {/* Draw mode banner */}
      {drawMode !== "idle" && (
        <div className="absolute top-16 left-3 right-14 z-20 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-black/88 backdrop-blur-md border border-orange-500/45 text-xs shadow-xl">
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

      {/* Bottom-Right: Adaptive Dark/Light Legend */}
      <div className="absolute bottom-3 right-3 z-10 pointer-events-none">
        <MapLegendShell tone={tone}>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-3 h-0.5 rounded-full"
              style={{ backgroundColor: palette.tripLineColor }}
            />
            Trips
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-2.5 h-2.5 rounded-sm border"
              style={{
                backgroundColor: `${palette.hotspotLineColor}44`,
                borderColor: palette.hotspotLineColor,
              }}
            />
            H3 Hex
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-3 h-0.5 rounded-full"
              style={{ backgroundColor: palette.corridorLineColor }}
            />
            OD Arcs
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-2 h-2 rounded-full"
              style={{ backgroundColor: palette.stayFillColor }}
            />
            Stays
          </span>
          {closureImpact && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-sm border"
                  style={{
                    backgroundColor: `${palette.closureFillColor}55`,
                    borderColor: palette.closureOutlineColor,
                  }}
                />
                Closure
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-3 h-0.5 rounded-full"
                  style={{ backgroundColor: palette.detourLineColor }}
                />
                Detours
              </span>
            </>
          )}
        </MapLegendShell>
      </div>
    </div>
  );
}
