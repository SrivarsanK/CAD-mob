"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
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
  buildTransitVehiclesGeoJson,
  clampMercatorLat,
  computeVehiclesBounds,
  emptyFeatureCollection,
  type IndexedTransitVehicle,
} from "@/lib/map/geometry";

interface TransitMapViewportProps {
  vehicles: readonly IndexedTransitVehicle[];
  feedKey: string;
  defaultCenter: [number, number];
  ownershipEpoch: number;
  basemapId: BasemapId;
  onBasemapChange: (id: BasemapId) => void;
  selectedVehicleKey: string | null;
  onSelectVehicle: (selectionKey: string | null) => void;
  emptyNotice?: string;
}

function registerTransitLayers(map: maplibregl.Map, basemapId: BasemapId): void {
  const palette = getOverlayPalette(basemapId);

  if (!map.getSource("transit-vehicles")) {
    map.addSource("transit-vehicles", {
      type: "geojson",
      data: emptyFeatureCollection(),
    });
  }

  if (!map.getLayer("transit-vehicles-halo")) {
    map.addLayer({
      id: "transit-vehicles-halo",
      type: "circle",
      source: "transit-vehicles",
      paint: {
        "circle-radius": ["case", ["==", ["get", "selected"], 1], 16, 10],
        "circle-color": ["get", "color"],
        "circle-opacity": ["case", ["==", ["get", "selected"], 1], 0.34, 0.16],
      },
    });
  }

  if (!map.getLayer("transit-vehicles-dot")) {
    map.addLayer({
      id: "transit-vehicles-dot",
      type: "circle",
      source: "transit-vehicles",
      paint: {
        "circle-radius": ["case", ["==", ["get", "selected"], 1], 8.5, 5.5],
        "circle-color": ["get", "color"],
        "circle-stroke-color": palette.vehicleStrokeColor,
        "circle-stroke-width": ["case", ["==", ["get", "selected"], 1], 2.5, 1.6],
        "circle-opacity": 0.96,
      },
    });
  }
}

export default function TransitMapViewport({
  vehicles,
  feedKey,
  defaultCenter,
  ownershipEpoch,
  basemapId,
  onBasemapChange,
  selectedVehicleKey,
  onSelectVehicle,
  emptyNotice,
}: TransitMapViewportProps) {
  const vehicleBounds = useMemo(() => computeVehiclesBounds(vehicles), [vehicles]);
  const vehicleBoundsSig = useMemo(() => boundsKey(vehicleBounds), [vehicleBounds]);
  const lastFittedFeedRef = useRef<string>("");
  const activePopupRef = useRef<maplibregl.Popup | null>(null);
  const lastFlownVehicleRef = useRef<string | null>(null);
  const onSelectRef = useRef(onSelectVehicle);

  useEffect(() => {
    onSelectRef.current = onSelectVehicle;
  }, [onSelectVehicle]);

  const handleStyleReady = useCallback((map: maplibregl.Map, activeBasemap: BasemapId) => {
    registerTransitLayers(map, activeBasemap);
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
    initialCenter: defaultCenter,
    initialZoom: 11.4,
    dataBounds: vehicleBounds,
    ownershipEpoch,
    onStyleReady: handleStyleReady,
  });

  // Sync decoded GTFS-RT vehicle GeoJSON
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleRevision === 0) return;
    (map.getSource("transit-vehicles") as maplibregl.GeoJSONSource | undefined)?.setData(
      buildTransitVehiclesGeoJson(vehicles, selectedVehicleKey),
    );
  }, [vehicles, selectedVehicleKey, mapRef, styleRevision]);

  // Smooth auto-fitBounds whenever a new feed or ownership change loads AND the target basemap style is active
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleRevision === 0 || !isStyleSynced) return;
    const fitToken = `${ownershipEpoch}:${feedKey}:${vehicleBoundsSig}`;
    if (lastFittedFeedRef.current === fitToken) return;
    const isInitial = lastFittedFeedRef.current === "";
    lastFittedFeedRef.current = fitToken;

    if (vehicleBounds) {
      fitData(isInitial ? 0 : 650);
    } else {
      map.easeTo({
        center: defaultCenter,
        zoom: 11.4,
        duration: isInitial ? 0 : 500,
      });
    }
  }, [
    feedKey,
    ownershipEpoch,
    vehicleBounds,
    vehicleBoundsSig,
    defaultCenter,
    fitData,
    isStyleSynced,
    mapRef,
    styleRevision,
  ]);

  // Fly to selected vehicle only when selection changes (never hijack camera on basemap switch)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleRevision === 0) return;
    if (!selectedVehicleKey) {
      lastFlownVehicleRef.current = null;
      activePopupRef.current?.remove();
      activePopupRef.current = null;
      return;
    }
    if (lastFlownVehicleRef.current === selectedVehicleKey) return;

    const target = vehicles.find((v) => v.selectionKey === selectedVehicleKey);
    if (!target) {
      lastFlownVehicleRef.current = null;
      activePopupRef.current?.remove();
      activePopupRef.current = null;
      return;
    }
    lastFlownVehicleRef.current = selectedVehicleKey;

    const clampedLat = clampMercatorLat(target.latitude);
    map.easeTo({
      center: [target.longitude, clampedLat],
      zoom: Math.max(map.getZoom(), 13.8),
      duration: 500,
    });

    activePopupRef.current?.remove();
    const popupEl = document.createElement("div");
    const title = document.createElement("div");
    title.className = "font-semibold text-white mb-1";
    title.textContent = `Route ${target.route_id ?? "N/A"} · ${target.label ?? target.vehicle_id ?? (target.entity_id || target.selectionKey)}`;

    const speedLine = document.createElement("div");
    speedLine.className = "font-mono text-[11px] text-cyan-300";
    const speedLabel =
      target.speed_mps != null ? `${(target.speed_mps * 3.6).toFixed(1)} km/h` : "Speed N/A";
    const bearingLabel =
      target.bearing != null ? ` | Heading ${Math.round(target.bearing)} deg` : "";
    speedLine.textContent = `${speedLabel}${bearingLabel}`;

    const coordLine = document.createElement("div");
    coordLine.className = "font-mono text-[10px] text-slate-400 mt-0.5";
    coordLine.textContent = `${target.latitude.toFixed(5)}, ${target.longitude.toFixed(5)}`;

    popupEl.append(title, speedLine, coordLine);
    // Keep popup lifecycle controlled directly by selection state (closeOnClick: false) so empty-map
    // clicks clear selection atomically and re-clicking the same vehicle always reopens its popup.
    activePopupRef.current = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      maxWidth: "260px",
    })
      .setLngLat([target.longitude, clampedLat])
      .setDOMContent(popupEl)
      .addTo(map);
  }, [selectedVehicleKey, vehicles, mapRef, styleRevision]);

  // Interactive click & hover on vehicle markers (empty map click clears selection & popup)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleRevision === 0) return;

    const handleClick = (ev: maplibregl.MapMouseEvent) => {
      if (!map.getLayer("transit-vehicles-dot")) return;
      const hits = map.queryRenderedFeatures(ev.point, {
        layers: ["transit-vehicles-dot"],
      });
      const first = hits[0];
      if (!first) {
        onSelectRef.current(null);
        return;
      }
      const key = String(first.properties?.selection_key ?? "");
      if (key) {
        onSelectRef.current(key);
      }
    };

    const handleMove = (ev: maplibregl.MapMouseEvent) => {
      if (!map.getLayer("transit-vehicles-dot")) return;
      const hits = map.queryRenderedFeatures(ev.point, {
        layers: ["transit-vehicles-dot"],
      });
      map.getCanvas().style.cursor = hits.length > 0 ? "pointer" : "";
    };

    map.on("click", handleClick);
    map.on("mousemove", handleMove);
    return () => {
      map.off("click", handleClick);
      map.off("mousemove", handleMove);
    };
  }, [mapRef, styleRevision]);

  // Dispose active vehicle popup only on unmount (preserves popup across basemap style switches)
  useEffect(() => {
    return () => {
      activePopupRef.current?.remove();
      activePopupRef.current = null;
    };
  }, []);

  if (webglUnavailable) {
    return (
      <MapWebGLFallback
        title="WebGL Context Unavailable"
        detail="MapLibre GL requires WebGL to render the live transit fleet map. Decoded GTFS-RT vehicles and trip updates remain available in the tables below."
      />
    );
  }

  const tone = resolved.definition.tone;

  return (
    <div className="relative w-full h-[420px] sm:h-[460px] rounded-2xl overflow-hidden border border-white/10 bg-[#090c14]">
      <div ref={containerRef} className="w-full h-full" />

      {/* Top-Left: Basemap Switcher + Status */}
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

      {/* Top-Right: Camera Controls */}
      <div className="absolute top-3 right-3 z-10">
        <MapCameraControls
          tone={tone}
          canFitData={Boolean(vehicleBounds)}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onFitData={() => fitData(500)}
          onResetView={resetView}
        />
      </div>

      {/* Empty vehicle overlay notice for TripUpdates-only feeds */}
      {vehicles.length === 0 && emptyNotice && (
        <div className="absolute inset-x-4 bottom-12 sm:bottom-4 z-10 mx-auto max-w-lg px-4 py-2.5 rounded-xl bg-[#0d1018]/90 backdrop-blur-md border border-white/15 text-xs text-slate-200 text-center shadow-lg">
          {emptyNotice}
        </div>
      )}

      {/* Bottom-Right: Route Legend */}
      <div className="absolute bottom-3 right-3 z-10 pointer-events-none">
        <MapLegendShell tone={tone}>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-500" />
            Red
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-orange-500" />
            Orange
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
            Green
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-500" />
            Blue / MTA
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-cyan-400" />
            Bus / Other
          </span>
        </MapLegendShell>
      </div>
    </div>
  );
}
