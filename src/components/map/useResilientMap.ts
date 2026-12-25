"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import {
  type BasemapId,
  buildOfflineGraticuleGeoJson,
  ensureMapLibreWorker,
  isPrimaryBasemapSourceLoaded,
  isWebGLSupported,
  OFFLINE_GRATICULE_SOURCE_ID,
  resolveBasemapProvider,
} from "@/lib/map/basemaps";
import type { BoundsTuple } from "@/lib/map/geometry";

const BASEMAP_LOAD_TIMEOUT_MS = 8500;
const TILE_ERROR_FALLBACK_THRESHOLD = 4;

const OVERLAY_SOURCE_IDS = new Set([
  "hotspots",
  "corridors",
  "trips",
  "stays",
  "closure-zone",
  "detours",
  "draft-draw",
  "transit-vehicles",
  OFFLINE_GRATICULE_SOURCE_ID,
]);

function isOverlaySource(sourceId: string | undefined): boolean {
  return sourceId !== undefined && OVERLAY_SOURCE_IDS.has(sourceId);
}

interface UseResilientMapOptions {
  basemapId: BasemapId;
  initialCenter: [number, number];
  initialZoom: number;
  dataBounds: BoundsTuple | null;
  ownershipEpoch?: number;
  onStyleReady: (map: maplibregl.Map, basemapId: BasemapId) => void;
}

export function useResilientMap({
  basemapId,
  initialCenter,
  initialZoom,
  dataBounds,
  ownershipEpoch = 0,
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
  const [appliedBasemapId, setAppliedBasemapId] = useState<BasemapId | null>(null);
  const [isLoadingStyle, setIsLoadingStyle] = useState<boolean>(true);

  const activeFallbackIndex =
    fallbackState.basemapId === basemapId ? fallbackState.index : 0;

  const resolved = resolveBasemapProvider(basemapId, activeFallbackIndex, dataBounds);

  const onStyleReadyRef = useRef(onStyleReady);
  const basemapIdRef = useRef(basemapId);
  const providerIdRef = useRef(resolved.provider.id);
  const primarySourceIdRef = useRef(resolved.provider.primarySourceId);
  const fallbackIndexRef = useRef(activeFallbackIndex);
  const canFallbackRef = useRef(resolved.canFallbackFurther);
  const appliedProviderKeyRef = useRef<string>("");
  const activeAppliedBasemapRef = useRef<BasemapId | null>(null);
  const basemapLoadedForCurrentRef = useRef<boolean>(false);
  const pendingFallbackRef = useRef<boolean>(false);
  const tileErrorsRef = useRef<number>(0);
  const timeoutRef = useRef<number | null>(null);
  const initialCenterRef = useRef(initialCenter);
  const initialZoomRef = useRef(initialZoom);
  const dataBoundsRef = useRef(dataBounds);
  const lastAppliedOwnershipEpochRef = useRef<number>(ownershipEpoch);

  const snapCameraToPublicTarget = useCallback((map: maplibregl.Map) => {
    if (dataBoundsRef.current) {
      map.fitBounds(dataBoundsRef.current, {
        padding: { top: 68, right: 56, bottom: 56, left: 56 },
        duration: 0,
        maxZoom: 15,
      });
    } else {
      map.jumpTo({
        center: initialCenterRef.current,
        zoom: initialZoomRef.current,
        bearing: 0,
        pitch: 0,
      });
    }
  }, []);

  useEffect(() => {
    onStyleReadyRef.current = onStyleReady;
  }, [onStyleReady]);

  useEffect(() => {
    basemapIdRef.current = basemapId;
    providerIdRef.current = resolved.provider.id;
    primarySourceIdRef.current = resolved.provider.primarySourceId;
    fallbackIndexRef.current = activeFallbackIndex;
    canFallbackRef.current = resolved.canFallbackFurther;
  }, [
    basemapId,
    resolved.provider.id,
    resolved.provider.primarySourceId,
    activeFallbackIndex,
    resolved.canFallbackFurther,
  ]);

  useEffect(() => {
    initialCenterRef.current = initialCenter;
    initialZoomRef.current = initialZoom;
  }, [initialCenter, initialZoom]);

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
    if (!canFallbackRef.current || pendingFallbackRef.current) return;
    pendingFallbackRef.current = true;
    clearWatchdog();
    const targetBasemap = basemapIdRef.current;
    const nextIdx = fallbackIndexRef.current + 1;
    fallbackIndexRef.current = nextIdx;
    tileErrorsRef.current = 0;
    setFallbackState({ basemapId: targetBasemap, index: nextIdx });
  }, [clearWatchdog]);

  const startWatchdog = useCallback(
    (providerKey: string) => {
      clearWatchdog();
      if (!canFallbackRef.current) return;
      timeoutRef.current = window.setTimeout(() => {
        if (
          appliedProviderKeyRef.current === providerKey &&
          !basemapLoadedForCurrentRef.current
        ) {
          triggerFallback();
        }
      }, BASEMAP_LOAD_TIMEOUT_MS);
    },
    [clearWatchdog, triggerFallback],
  );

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
    const initialKey = `${initialResolved.definition.id}:${initialResolved.resolvedIndex}`;
    appliedProviderKeyRef.current = initialKey;
    providerIdRef.current = initialResolved.provider.id;
    primarySourceIdRef.current = initialResolved.provider.primarySourceId;
    basemapLoadedForCurrentRef.current = false;
    pendingFallbackRef.current = false;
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

    const markBasemapReady = () => {
      if (basemapLoadedForCurrentRef.current) return;
      basemapLoadedForCurrentRef.current = true;
      clearWatchdog();
      setIsLoadingStyle(false);
    };

    const handleStyleLoad = () => {
      const activeId = basemapIdRef.current;
      activeAppliedBasemapRef.current = activeId;
      onStyleReadyRef.current(map, activeId);
      setAppliedBasemapId(activeId);
      setStyleRevision((rev) => rev + 1);

      // Pure local Offline Grid has no remote basemap tile sources, so it is ready immediately.
      // Online vector/raster providers keep the provider watchdog armed until actual basemap
      // source data loads (catching stalled raster tile servers like Satellite/OSM).
      if (providerIdRef.current === "offline-grid") {
        markBasemapReady();
      }
    };

    const handleSourceData = (ev: maplibregl.MapSourceDataEvent) => {
      if (basemapLoadedForCurrentRef.current) return;
      if (
        !isPrimaryBasemapSourceLoaded(
          { primarySourceId: primarySourceIdRef.current },
          ev,
        )
      ) {
        return;
      }
      markBasemapReady();
    };

    const handleError = (ev: maplibregl.ErrorEvent) => {
      const errMsg = ev.error?.message ?? "";
      // Ignore abort errors triggered during fast pans or style switches.
      if (/abort/i.test(errMsg)) return;

      const sourceId =
        "sourceId" in ev && typeof ev.sourceId === "string" ? ev.sourceId : undefined;
      if (isOverlaySource(sourceId)) return;

      // Style-level failure before any basemap source loaded triggers immediate fallback.
      if (!sourceId && !basemapLoadedForCurrentRef.current) {
        triggerFallback();
        return;
      }

      tileErrorsRef.current += 1;
      if (tileErrorsRef.current >= TILE_ERROR_FALLBACK_THRESHOLD) {
        triggerFallback();
      }
    };

    map.on("style.load", handleStyleLoad);
    map.on("sourcedata", handleSourceData);
    map.on("error", handleError);

    if (initialResolved.provider.id !== "offline-grid") {
      startWatchdog(initialKey);
    }
    mapRef.current = map;

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(container);

    return () => {
      clearWatchdog();
      resizeObserver.disconnect();
      map.off("style.load", handleStyleLoad);
      map.off("sourcedata", handleSourceData);
      map.off("error", handleError);
      map.remove();
      mapRef.current = null;
      appliedProviderKeyRef.current = "";
      activeAppliedBasemapRef.current = null;
    };
  }, [clearWatchdog, startWatchdog, triggerFallback]);

  // Synchronously snap camera whenever dataset/feed ownership changes (even if outgoing style was online)
  // so no animated transition window can expose the prior private area to a newly selected provider.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (lastAppliedOwnershipEpochRef.current === ownershipEpoch) return;
    lastAppliedOwnershipEpochRef.current = ownershipEpoch;
    snapCameraToPublicTarget(map);
  }, [ownershipEpoch, snapCameraToPublicTarget]);

  // Apply style changes when basemapId or fallback provider advances
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const nextKey = `${resolved.definition.id}:${resolved.resolvedIndex}`;
    if (appliedProviderKeyRef.current === nextKey) return;

    const wasOffline = activeAppliedBasemapRef.current === "offline";
    const leavingOfflineToOnline = wasOffline && resolved.provider.id !== "offline-grid";
    const ownershipChanged = lastAppliedOwnershipEpochRef.current !== ownershipEpoch;

    // Synchronously move the camera to the target view BEFORE requesting online tiles when
    // leaving Offline Grid or changing feed ownership so prior private bounds never reach
    // any newly activated external tile provider.
    if (leavingOfflineToOnline || ownershipChanged) {
      lastAppliedOwnershipEpochRef.current = ownershipEpoch;
      snapCameraToPublicTarget(map);
    }

    appliedProviderKeyRef.current = nextKey;
    providerIdRef.current = resolved.provider.id;
    primarySourceIdRef.current = resolved.provider.primarySourceId;
    basemapLoadedForCurrentRef.current = false;
    pendingFallbackRef.current = false;
    tileErrorsRef.current = 0;

    const rafId = window.requestAnimationFrame(() => setIsLoadingStyle(true));
    if (resolved.provider.id !== "offline-grid") {
      startWatchdog(nextKey);
    } else {
      clearWatchdog();
    }
    map.setStyle(resolved.provider.style, { diff: false });

    return () => window.cancelAnimationFrame(rafId);
  }, [
    clearWatchdog,
    ownershipEpoch,
    resolved.definition.id,
    resolved.provider.id,
    resolved.provider.primarySourceId,
    resolved.provider.style,
    resolved.resolvedIndex,
    snapCameraToPublicTarget,
    startWatchdog,
  ]);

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
    isStyleSynced: appliedBasemapId === basemapId,
    isLoadingStyle,
    webglUnavailable,
    resolved,
    zoomIn,
    zoomOut,
    fitData,
    resetView,
  };
}
