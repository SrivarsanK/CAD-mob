"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import {
  type BasemapId,
  buildOfflineGraticuleGeoJson,
  ensureMapLibreWorker,
  isWebGLSupported,
  OFFLINE_GRATICULE_SOURCE_ID,
  resolveBasemapProvider,
} from "@/lib/map/basemaps";
import type { BoundsTuple } from "@/lib/map/geometry";

const STYLE_LOAD_TIMEOUT_MS = 7500;
const TILE_ERROR_FALLBACK_THRESHOLD = 4;

interface UseResilientMapOptions {
  basemapId: BasemapId;
  initialCenter: [number, number];
  initialZoom: number;
  dataBounds: BoundsTuple | null;
  onStyleReady: (map: maplibregl.Map, basemapId: BasemapId) => void;
}

export function useResilientMap({
  basemapId,
  initialCenter,
  initialZoom,
  dataBounds,
  onStyleReady,
}: UseResilientMapOptions) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  const [webglUnavailable, setWebglUnavailable] = useState<boolean>(false);
  const [fallbackState, setFallbackState] = useState<{
    basemapId: BasemapId;
    index: number;
  }>({ basemapId, index: 0 });
  const [styleRevision, setStyleRevision] = useState<number>(0);
  const [isLoadingStyle, setIsLoadingStyle] = useState<boolean>(true);

  const activeFallbackIndex =
    fallbackState.basemapId === basemapId ? fallbackState.index : 0;

  const resolved = resolveBasemapProvider(basemapId, activeFallbackIndex, dataBounds);

  const onStyleReadyRef = useRef(onStyleReady);
  const basemapIdRef = useRef(basemapId);
  const fallbackIndexRef = useRef(activeFallbackIndex);
  const canFallbackRef = useRef(resolved.canFallbackFurther);
  const appliedProviderKeyRef = useRef<string>("");
  const styleLoadedForCurrentRef = useRef<boolean>(false);
  const tileErrorsRef = useRef<number>(0);
  const timeoutRef = useRef<number | null>(null);
  const initialCenterRef = useRef(initialCenter);
  const initialZoomRef = useRef(initialZoom);
  const dataBoundsRef = useRef(dataBounds);

  useEffect(() => {
    onStyleReadyRef.current = onStyleReady;
  }, [onStyleReady]);

  useEffect(() => {
    basemapIdRef.current = basemapId;
    fallbackIndexRef.current = activeFallbackIndex;
    canFallbackRef.current = resolved.canFallbackFurther;
  }, [basemapId, activeFallbackIndex, resolved.canFallbackFurther]);

  useEffect(() => {
    dataBoundsRef.current = dataBounds;
  }, [dataBounds]);

  const clearWatchdog = useCallback(() => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const triggerFallback = useCallback(() => {
    if (!canFallbackRef.current) return;
    clearWatchdog();
    const targetBasemap = basemapIdRef.current;
    const nextIdx = fallbackIndexRef.current + 1;
    fallbackIndexRef.current = nextIdx;
    tileErrorsRef.current = 0;
    setFallbackState({ basemapId: targetBasemap, index: nextIdx });
  }, [clearWatchdog]);

  const startWatchdog = useCallback(() => {
    clearWatchdog();
    if (!canFallbackRef.current) return;
    timeoutRef.current = window.setTimeout(() => {
      if (!styleLoadedForCurrentRef.current) {
        triggerFallback();
      }
    }, STYLE_LOAD_TIMEOUT_MS);
  }, [clearWatchdog, triggerFallback]);

  // Initialize MapLibre GL map once
  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) return;

    if (!isWebGLSupported()) {
      const id = window.requestAnimationFrame(() => {
        setWebglUnavailable(true);
        setIsLoadingStyle(false);
      });
      return () => window.cancelAnimationFrame(id);
    }

    ensureMapLibreWorker();

    const initialResolved = resolveBasemapProvider(
      basemapIdRef.current,
      fallbackIndexRef.current,
      dataBoundsRef.current,
    );
    appliedProviderKeyRef.current = `${initialResolved.definition.id}:${initialResolved.resolvedIndex}`;
    styleLoadedForCurrentRef.current = false;
    tileErrorsRef.current = 0;

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container,
        style: initialResolved.provider.style,
        center: initialCenterRef.current,
        zoom: initialZoomRef.current,
        attributionControl: false,
      });
    } catch {
      const id = window.requestAnimationFrame(() => {
        setWebglUnavailable(true);
        setIsLoadingStyle(false);
      });
      return () => window.cancelAnimationFrame(id);
    }

    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");

    const handleStyleLoad = () => {
      styleLoadedForCurrentRef.current = true;
      clearWatchdog();
      onStyleReadyRef.current(map, basemapIdRef.current);
      setIsLoadingStyle(false);
      setStyleRevision((rev) => rev + 1);
    };

    const handleError = (ev: maplibregl.ErrorEvent) => {
      const errMsg = ev.error?.message ?? "";
      // Ignore abort errors triggered during fast pans or style switches.
      if (/abort/i.test(errMsg)) return;

      if (!styleLoadedForCurrentRef.current) {
        triggerFallback();
        return;
      }

      const sourceId =
        "sourceId" in ev && typeof ev.sourceId === "string" ? ev.sourceId : undefined;
      // Only count failures from basemap tile sources, not user GeoJSON overlays.
      const isOverlaySource =
        sourceId === "hotspots" ||
        sourceId === "corridors" ||
        sourceId === "trips" ||
        sourceId === "stays" ||
        sourceId === "closure-zone" ||
        sourceId === "detours" ||
        sourceId === "draft-draw" ||
        sourceId === "transit-vehicles" ||
        sourceId === OFFLINE_GRATICULE_SOURCE_ID;

      if (!isOverlaySource) {
        tileErrorsRef.current += 1;
        if (tileErrorsRef.current >= TILE_ERROR_FALLBACK_THRESHOLD) {
          triggerFallback();
        }
      }
    };

    map.on("style.load", handleStyleLoad);
    map.on("error", handleError);

    startWatchdog();
    mapRef.current = map;

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(container);

    return () => {
      clearWatchdog();
      resizeObserver.disconnect();
      map.off("style.load", handleStyleLoad);
      map.off("error", handleError);
      map.remove();
      mapRef.current = null;
      appliedProviderKeyRef.current = "";
    };
  }, [clearWatchdog, startWatchdog, triggerFallback]);

  // Apply style changes when basemapId or fallback provider advances
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const nextKey = `${resolved.definition.id}:${resolved.resolvedIndex}`;
    if (appliedProviderKeyRef.current === nextKey) return;

    appliedProviderKeyRef.current = nextKey;
    styleLoadedForCurrentRef.current = false;
    tileErrorsRef.current = 0;
    const rafId = window.requestAnimationFrame(() => setIsLoadingStyle(true));
    startWatchdog();
    map.setStyle(resolved.provider.style, { diff: false });

    return () => window.cancelAnimationFrame(rafId);
  }, [resolved.definition.id, resolved.resolvedIndex, resolved.provider.style, startWatchdog]);

  // Refresh offline coordinate grid when bounds change while offline grid is active
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleRevision === 0) return;
    if (resolved.provider.id !== "offline-grid") return;
    const src = map.getSource(OFFLINE_GRATICULE_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData(buildOfflineGraticuleGeoJson(dataBounds));
    }
  }, [dataBounds, resolved.provider.id, styleRevision]);

  const zoomIn = useCallback(() => {
    mapRef.current?.zoomIn({ duration: 240 });
  }, []);

  const zoomOut = useCallback(() => {
    mapRef.current?.zoomOut({ duration: 240 });
  }, []);

  const fitData = useCallback((duration = 550) => {
    const map = mapRef.current;
    const bounds = dataBoundsRef.current;
    if (!map || !bounds) return;
    map.fitBounds(bounds, {
      padding: { top: 68, right: 56, bottom: 56, left: 56 },
      duration,
      maxZoom: 15,
    });
  }, []);

  const resetView = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    if (dataBoundsRef.current) {
      map.fitBounds(dataBoundsRef.current, {
        padding: { top: 68, right: 56, bottom: 56, left: 56 },
        bearing: 0,
        pitch: 0,
        duration: 450,
        maxZoom: 15,
      });
    } else {
      map.easeTo({
        center: initialCenterRef.current,
        zoom: initialZoomRef.current,
        bearing: 0,
        pitch: 0,
        duration: 450,
      });
    }
  }, []);

  return {
    containerRef,
    mapRef,
    styleRevision,
    isLoadingStyle,
    webglUnavailable,
    resolved,
    zoomIn,
    zoomOut,
    fitData,
    resetView,
  };
}
