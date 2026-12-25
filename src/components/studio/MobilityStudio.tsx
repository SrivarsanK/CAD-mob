"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Box,
  Cpu,
  Download,
  Flame,
  Layers,
  MapPin,
  Pentagon,
  Route,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
} from "lucide-react";
import { BUNDLED_SAMPLES, type BundledSample, formatDatasetLabel } from "@/lib/datasets/catalog";
import {
  type BasemapId,
  DEFAULT_BASEMAP_ID,
  getBasemapDefinition,
} from "@/lib/map/basemaps";
import {
  analyzeTrajectoriesWasm,
  getEngineInfo,
  simulateZoneClosureWasm,
} from "@/lib/wasm/client";
import {
  type AnalysisConfig,
  type AnalysisReport,
  type ClosureImpactReport,
  type ClosureZone,
  type DatasetFormat,
  DEFAULT_ANALYSIS_CONFIG,
  type EngineInfo,
} from "@/lib/wasm/types";
import HistogramChart from "./HistogramChart";
import MapLibreViewport, {
  type DrawMode,
  type LayerVisibility,
} from "./MapLibreViewport";

type InspectorTab = "overview" | "od" | "hotspots" | "closure";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MiB local browser guard

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function formatDuration(secs?: number): string {
  if (secs === undefined || !Number.isFinite(secs)) return "N/A";
  if (secs < 60) return `${Math.round(secs)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return `${mins}m ${rem}s`;
}

export default function MobilityStudio() {
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);
  const [activeSampleId, setActiveSampleId] = useState<string>(BUNDLED_SAMPLES[0].id);
  const [sourceLabel, setSourceLabel] = useState<string>(BUNDLED_SAMPLES[0].name);
  const [rawInput, setRawInput] = useState<string>("");
  const [inputFormat, setInputFormat] = useState<DatasetFormat>("auto");
  const [config, setConfig] = useState<AnalysisConfig>({
    ...DEFAULT_ANALYSIS_CONFIG,
    h3_resolution: BUNDLED_SAMPLES[0].defaultH3Res,
  });

  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [computeMs, setComputeMs] = useState<number | null>(null);
  const [closureImpact, setClosureImpact] = useState<ClosureImpactReport | null>(null);
  const [closureMs, setClosureMs] = useState<number | null>(null);
  const [activeClosureZone, setActiveClosureZone] = useState<ClosureZone | null>(null);

  const [busy, setBusy] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>("overview");
  const [drawMode, setDrawMode] = useState<DrawMode>("idle");
  const [drawSessionId, setDrawSessionId] = useState<number>(0);
  const [basemapId, setBasemapId] = useState<BasemapId>(DEFAULT_BASEMAP_ID);
  const [preferredOnlineBasemap, setPreferredOnlineBasemap] = useState<BasemapId>(DEFAULT_BASEMAP_ID);
  const [ownershipEpoch, setOwnershipEpoch] = useState<number>(0);
  const [resolvedProvider, setResolvedProvider] = useState<{
    name: string;
    isFallback: boolean;
  }>({ name: getBasemapDefinition(DEFAULT_BASEMAP_ID).providers[0].name, isFallback: false });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [layers, setLayers] = useState<LayerVisibility>({
    trips: true,
    hotspots: true,
    corridors: true,
    stays: true,
    detours: true,
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestGenRef = useRef<number>(0);
  const basemapUserChangeSeqRef = useRef<number>(0);
  const preferredOnlineBasemapRef = useRef<BasemapId>(DEFAULT_BASEMAP_ID);

  const cancelDraw = useCallback(() => {
    setDrawMode("idle");
    setDrawSessionId((n) => n + 1);
  }, []);

  const toggleDrawMode = (nextMode: Exclude<DrawMode, "idle">) => {
    setDrawSessionId((n) => n + 1);
    setDrawMode((prev) => (prev === nextMode ? "idle" : nextMode));
  };

  const handleBasemapChange = useCallback((nextId: BasemapId) => {
    basemapUserChangeSeqRef.current += 1;
    setBasemapId(nextId);
    if (nextId !== "offline") {
      preferredOnlineBasemapRef.current = nextId;
      setPreferredOnlineBasemap(nextId);
    }
  }, []);

  const handleResolvedProviderChange = useCallback((name: string, isFallback: boolean) => {
    setResolvedProvider((prev) =>
      prev.name === name && prev.isFallback === isFallback ? prev : { name, isFallback },
    );
  }, []);

  const executeAnalysisRun = useCallback(
    async (params: {
      gen: number;
      sampleId: string;
      label: string;
      payload: string;
      fmt: DatasetFormat;
      cfg: AnalysisConfig;
      closureZone: ClosureZone | null;
      nextBasemap?: BasemapId;
      expectedBasemapSeq?: number;
      forceBasemap?: boolean;
    }) => {
      const {
        gen,
        sampleId,
        label,
        payload,
        fmt,
        cfg,
        closureZone,
        nextBasemap,
        expectedBasemapSeq,
        forceBasemap,
      } = params;
      if (!payload.trim()) {
        if (gen !== requestGenRef.current) return;
        setReport(null);
        setComputeMs(null);
        setClosureImpact(null);
        setClosureMs(null);
        setActiveClosureZone(null);
        setError("Input dataset is empty.");
        setBusy(false);
        return;
      }

      try {
        const res = await analyzeTrajectoriesWasm(payload, { format: fmt, config: cfg });
        if (gen !== requestGenRef.current) return;

        let nextClosureImpact: ClosureImpactReport | null = null;
        let nextClosureMs: number | null = null;
        if (closureZone) {
          const closureRes = await simulateZoneClosureWasm(payload, closureZone, {
            format: fmt,
            config: cfg,
          });
          if (gen !== requestGenRef.current) return;
          nextClosureImpact = closureRes.data;
          nextClosureMs = closureRes.elapsedMs;
        }

        // Atomic commit: dataset identity, report, and closure result always match one completed run.
        setActiveSampleId(sampleId);
        setSourceLabel(label);
        setRawInput(payload);
        setInputFormat(fmt);
        setConfig(cfg);
        if (
          nextBasemap &&
          (forceBasemap ||
            expectedBasemapSeq === undefined ||
            basemapUserChangeSeqRef.current === expectedBasemapSeq)
        ) {
          setBasemapId(nextBasemap);
        }
        setReport(res.data);
        setComputeMs(res.elapsedMs);
        setActiveClosureZone(closureZone);
        setClosureImpact(nextClosureImpact);
        setClosureMs(nextClosureMs);
        setError(null);
      } catch (err) {
        if (gen !== requestGenRef.current) return;
        const message = err instanceof Error ? err.message : "Failed to analyze dataset in WASM.";
        setReport(null);
        setComputeMs(null);
        setClosureImpact(null);
        setClosureMs(null);
        setActiveClosureZone(null);
        setError(message);
      } finally {
        if (gen === requestGenRef.current) {
          setBusy(false);
        }
      }
    },
    [],
  );

  const loadBundledSample = useCallback(
    async (sample: BundledSample) => {
      const gen = ++requestGenRef.current;
      const basemapSeqAtStart = basemapUserChangeSeqRef.current;
      if (activeSampleId === "local") {
        setOwnershipEpoch((n) => n + 1);
      }
      setBusy(true);
      setError(null);
      setReport(null);
      setComputeMs(null);
      setClosureImpact(null);
      setClosureMs(null);
      setActiveClosureZone(null);
      cancelDraw();

      const nextConfig: AnalysisConfig = {
        ...config,
        h3_resolution: sample.defaultH3Res,
      };

      try {
        const res = await fetch(sample.path);
        if (!res.ok) {
          throw new Error(`Could not load sample fixture (${res.status}).`);
        }
        const text = await res.text();
        if (gen !== requestGenRef.current) return;

        await executeAnalysisRun({
          gen,
          sampleId: sample.id,
          label: sample.name,
          payload: text,
          fmt: sample.format,
          cfg: nextConfig,
          closureZone: null,
          nextBasemap: preferredOnlineBasemapRef.current,
          expectedBasemapSeq: basemapSeqAtStart,
        });
      } catch (err) {
        if (gen !== requestGenRef.current) return;
        setError(err instanceof Error ? err.message : "Failed to load bundled sample.");
        setBusy(false);
      }
    },
    [activeSampleId, cancelDraw, config, executeAnalysisRun],
  );

  // Initial engine metadata + default Porto sample load (shares requestGenRef to prevent race overwrite)
  useEffect(() => {
    let unmounted = false;
    const gen = ++requestGenRef.current;

    (async () => {
      try {
        const info = await getEngineInfo();
        if (!unmounted) setEngineInfo(info);
      } catch {
        // Handled cleanly when analysis triggers
      }

      const initialSample = BUNDLED_SAMPLES[0];
      try {
        const res = await fetch(initialSample.path);
        if (!res.ok) throw new Error(`Could not load sample fixture (${res.status}).`);
        const text = await res.text();
        if (unmounted || gen !== requestGenRef.current) return;

        const initialConfig: AnalysisConfig = {
          ...DEFAULT_ANALYSIS_CONFIG,
          h3_resolution: initialSample.defaultH3Res,
        };
        await executeAnalysisRun({
          gen,
          sampleId: initialSample.id,
          label: initialSample.name,
          payload: text,
          fmt: initialSample.format,
          cfg: initialConfig,
          closureZone: null,
        });
      } catch (err) {
        if (unmounted || gen !== requestGenRef.current) return;
        setError(err instanceof Error ? err.message : "Failed to initialize WASM engine.");
        setBusy(false);
      }
    })();

    return () => {
      unmounted = true;
    };
  }, [executeAnalysisRun]);

  const handleLocalFile = async (file: File) => {
    if (file.size > MAX_UPLOAD_BYTES) {
      setError("File exceeds 25 MiB browser memory safety limit.");
      return;
    }

    const gen = ++requestGenRef.current;
    setBusy(true);
    setError(null);
    setReport(null);
    setComputeMs(null);
    setClosureImpact(null);
    setClosureMs(null);
    setActiveClosureZone(null);
    cancelDraw();

    try {
      const text = await file.text();
      if (gen !== requestGenRef.current) return;
      if (!text.trim()) {
        setError(`Local file "${file.name}" is empty.`);
        setBusy(false);
        return;
      }

      // Protect private uploaded bounds by switching to Offline Grid before fitting the camera.
      // Users can explicitly opt in to overlay their local upload on real streets with one click.
      await executeAnalysisRun({
        gen,
        sampleId: "local",
        label: `Local File: ${file.name}`,
        payload: text,
        fmt: "auto",
        cfg: config,
        closureZone: null,
        nextBasemap: "offline",
        forceBasemap: true,
      });
    } catch (err) {
      if (gen !== requestGenRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to read local file.");
      setBusy(false);
    }
  };

  const applyClosure = async (zone: ClosureZone) => {
    cancelDraw();
    setActiveTab("closure");
    if (!rawInput.trim() || !report) return;

    const gen = ++requestGenRef.current;
    setBusy(true);
    setError(null);
    setClosureImpact(null);
    setClosureMs(null);

    try {
      const res = await simulateZoneClosureWasm(rawInput, zone, {
        format: inputFormat,
        config,
      });
      if (gen !== requestGenRef.current) return;
      setActiveClosureZone(zone);
      setClosureImpact(res.data);
      setClosureMs(res.elapsedMs);
    } catch (err) {
      if (gen !== requestGenRef.current) return;
      setActiveClosureZone(null);
      setClosureImpact(null);
      setClosureMs(null);
      setError(err instanceof Error ? err.message : "Zone-closure simulation failed.");
    } finally {
      if (gen === requestGenRef.current) {
        setBusy(false);
      }
    }
  };

  const clearClosure = () => {
    const wasBusy = busy;
    const gen = ++requestGenRef.current;
    setActiveClosureZone(null);
    setClosureImpact(null);
    setClosureMs(null);
    cancelDraw();
    if (wasBusy && rawInput.trim()) {
      setBusy(true);
      void executeAnalysisRun({
        gen,
        sampleId: activeSampleId,
        label: sourceLabel,
        payload: rawInput,
        fmt: inputFormat,
        cfg: config,
        closureZone: null,
      });
    } else {
      setBusy(false);
    }
  };

  const updateResolution = async (resVal: number) => {
    if (!rawInput.trim()) return;
    const gen = ++requestGenRef.current;
    setBusy(true);
    setError(null);
    const nextConfig = { ...config, h3_resolution: resVal };
    await executeAnalysisRun({
      gen,
      sampleId: activeSampleId,
      label: sourceLabel,
      payload: rawInput,
      fmt: inputFormat,
      cfg: nextConfig,
      closureZone: activeClosureZone,
    });
  };

  const updateMaxSpeed = async (maxSpeed: number) => {
    if (!rawInput.trim()) return;
    const gen = ++requestGenRef.current;
    setBusy(true);
    setError(null);
    const nextConfig = { ...config, max_speed_kmh: maxSpeed };
    await executeAnalysisRun({
      gen,
      sampleId: activeSampleId,
      label: sourceLabel,
      payload: rawInput,
      fmt: inputFormat,
      cfg: nextConfig,
      closureZone: activeClosureZone,
    });
  };

  const exportEnabled = Boolean(report) && !busy && !error;

  const exportGeoJson = () => {
    if (!report || !exportEnabled) return;
    const features: GeoJSON.Feature[] = [
      ...report.trips.map((t) => ({
        type: "Feature" as const,
        properties: {
          layer: "trip",
          id: t.id,
          distance_km: t.distance_km,
          duration_secs: t.duration_secs ?? null,
          mean_speed_kmh: t.mean_speed_kmh ?? null,
        },
        geometry: { type: "LineString" as const, coordinates: t.coordinates },
      })),
      ...report.hotspots.map((h) => ({
        type: "Feature" as const,
        properties: {
          layer: "h3_hotspot",
          cell_id: h.cell_id,
          point_count: h.point_count,
          trip_count: h.trip_count,
          stay_count: h.stay_count,
          density_score: h.density_score,
        },
        geometry: { type: "Polygon" as const, coordinates: [h.boundary] },
      })),
    ];
    if (closureImpact) {
      features.push({
        type: "Feature",
        properties: {
          layer: "closure_zone",
          affected_trips: closureImpact.affected_trips,
          detour_delta_km: closureImpact.detour_delta_km,
        },
        geometry: { type: "Polygon", coordinates: [closureImpact.zone_polygon] },
      });
    }
    downloadTextFile(
      `cad-mob-${activeSampleId}-export.geojson`,
      JSON.stringify({ type: "FeatureCollection", features }, null, 2),
      "application/geo+json",
    );
  };

  const exportOdCsv = () => {
    if (!report || !exportEnabled) return;
    const header = "origin_h3,destination_h3,trip_count,share_pct,mean_distance_km,mean_duration_secs";
    const rows = report.od_matrix.map(
      (r) =>
        `${r.origin_cell},${r.destination_cell},${r.trip_count},${r.share_pct},${r.mean_distance_km},${r.mean_duration_secs ?? ""}`,
    );
    downloadTextFile(
      `cad-mob-${activeSampleId}-od-matrix.csv`,
      [header, ...rows].join("\n") + "\n",
      "text/csv",
    );
  };

  const exportReportJson = () => {
    if (!report || !exportEnabled) return;
    downloadTextFile(
      `cad-mob-${activeSampleId}-report.json`,
      JSON.stringify({ source: sourceLabel, analysis: report, closureImpact }, null, 2),
      "application/json",
    );
  };

  const activeSampleObj = BUNDLED_SAMPLES.find((s) => s.id === activeSampleId);

  return (
    <main
      className="v2-root min-h-screen pt-22 px-4 sm:px-6 pb-10 max-w-[1640px] mx-auto flex flex-col gap-5"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        const file = e.dataTransfer.files[0];
        if (file) void handleLocalFile(file);
      }}
    >
      {/* Drag overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center pointer-events-none">
          <div className="p-10 rounded-3xl border-2 border-dashed border-claude-accent bg-claude-surface text-center space-y-2">
            <Upload className="mx-auto text-claude-accent" size={36} />
            <div className="text-lg font-bold text-white">
              Drop GeoJSON, Porto CSV, T-Drive CSV, or GTFS File
            </div>
            <div className="text-xs text-claude-text-secondary font-mono">
              Parsed 100% locally in Rust WebAssembly (opens on Offline Grid first; opt in to streets anytime)
            </div>
          </div>
        </div>
      )}

      {/* Header + Dataset Bar */}
      <header className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight claude-gradient-text">
              Urban Mobility Studio
            </h1>
            {engineInfo && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-claude-accent/15 border border-claude-accent/30 text-[11px] font-mono text-violet-200">
                <Cpu size={12} />
                {engineInfo.name} v{engineInfo.version} ({engineInfo.target})
              </span>
            )}
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-[11px] font-mono text-emerald-300">
              <ShieldCheck size={12} />
              Zero Server Upload
            </span>
          </div>
          <p className="text-xs sm:text-sm text-claude-text-secondary">
            Active dataset: <span className="text-white font-medium">{sourceLabel}</span>
            {report && (
              <>
                {" "}
                &middot; Detected:{" "}
                <span className="font-mono text-violet-300">
                  {formatDatasetLabel(report.detected_format)}
                </span>
                {computeMs !== null && (
                  <>
                    {" "}
                    &middot; WASM compute:{" "}
                    <span className="font-mono text-emerald-300">{computeMs.toFixed(1)} ms</span>
                  </>
                )}
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {BUNDLED_SAMPLES.map((sample) => (
            <button
              key={sample.id}
              type="button"
              onClick={() => void loadBundledSample(sample)}
              disabled={busy}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                activeSampleId === sample.id
                  ? "bg-claude-accent text-white border-claude-accent shadow-lg shadow-claude-accent/20"
                  : "bg-white/[0.04] text-claude-text-secondary border-white/10 hover:text-white hover:bg-white/10"
              }`}
            >
              {sample.city.split(",")[0]} ({sample.formatLabel.split(" ")[0]})
            </button>
          ))}

          <input
            ref={fileInputRef}
            type="file"
            accept=".geojson,.json,.csv,.txt"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleLocalFile(file);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white/10 hover:bg-white/15 border border-white/15 text-white transition-colors"
          >
            <Upload size={14} />
            Load Local File
          </button>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200"
        >
          <AlertTriangle size={16} className="text-red-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 100% Real Computed KPI Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <KpiCard
          label="Valid Trips"
          value={report ? report.cleaning.valid_trips.toLocaleString() : "N/A"}
          sub={
            report
              ? `${report.cleaning.dropped_trips} dropped / ${report.cleaning.raw_trips} raw`
              : busy
                ? "Computing in WASM..."
                : "No valid dataset loaded"
          }
        />
        <KpiCard
          label="Cleaned GPS Points"
          value={report ? report.cleaning.valid_points.toLocaleString() : "N/A"}
          sub={
            report
              ? `${
                  report.cleaning.dropped_invalid_coords +
                  report.cleaning.dropped_duplicate_timestamps +
                  report.cleaning.dropped_speed_outliers
                } filtered`
              : ""
          }
        />
        <KpiCard
          label="Total Distance"
          value={report ? `${report.total_distance_km.toFixed(1)} km` : "N/A"}
          sub={
            report
              ? `Median ${report.distance_km_stats.median.toFixed(2)} km/trip`
              : ""
          }
        />
        <KpiCard
          label="Median Speed"
          value={
            report && report.speed_kmh_stats.count > 0
              ? `${report.speed_kmh_stats.median.toFixed(1)} km/h`
              : "N/A"
          }
          sub={
            report && report.speed_kmh_stats.count > 0
              ? `P90 ${report.speed_kmh_stats.p90.toFixed(1)} km/h`
              : "Geometry only"
          }
        />
        <KpiCard
          label={`Active H3 (Res ${config.h3_resolution})`}
          value={report ? report.unique_cells.toLocaleString() : "N/A"}
          sub={report ? `${report.od_matrix.length} top OD pairs` : ""}
        />
        <KpiCard
          label="Stay-Points"
          value={report ? report.stay_points.length.toLocaleString() : "N/A"}
          sub={
            computeMs !== null
              ? `WASM: ${computeMs.toFixed(1)} ms`
              : "Sliding dwell cluster"
          }
        />
      </section>

      {/* Main Split Workspace */}
      <section className="grid grid-cols-12 gap-5 flex-1">
        {/* Left 8 Columns: MapLibre GL + Controls */}
        <div className="col-span-12 lg:col-span-8 flex flex-col gap-3">
          {/* Map Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-claude-surface border border-white/10">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-mono uppercase text-claude-text-muted mr-1">
                <Layers size={13} />
                Layers:
              </span>
              {(
                [
                  ["trips", "Trips"],
                  ["hotspots", "H3 Hex"],
                  ["corridors", "OD Arcs"],
                  ["stays", "Stays"],
                  ["detours", "Detours"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setLayers((prev) => ({ ...prev, [key]: !prev[key] }))}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                    layers[key]
                      ? "bg-white/10 text-white border-white/20"
                      : "bg-transparent text-claude-text-muted border-white/5 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeSampleObj && (
                <button
                  type="button"
                  onClick={() => void applyClosure(activeSampleObj.presetClosure)}
                  disabled={busy || !report}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-200 transition-colors disabled:opacity-40"
                >
                  <AlertTriangle size={12} />
                  {activeSampleObj.presetClosureLabel}
                </button>
              )}
              <button
                type="button"
                onClick={() => toggleDrawMode("bbox")}
                disabled={!report}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors disabled:opacity-40 ${
                  drawMode === "bbox"
                    ? "bg-orange-500 text-white border-orange-400"
                    : "bg-white/5 text-slate-200 border-white/10 hover:bg-white/10"
                }`}
              >
                <Box size={12} />
                Draw Box
              </button>
              <button
                type="button"
                onClick={() => toggleDrawMode("polygon")}
                disabled={!report}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors disabled:opacity-40 ${
                  drawMode === "polygon"
                    ? "bg-orange-500 text-white border-orange-400"
                    : "bg-white/5 text-slate-200 border-white/10 hover:bg-white/10"
                }`}
              >
                <Pentagon size={12} />
                Draw Polygon
              </button>
              {closureImpact && (
                <button
                  type="button"
                  onClick={clearClosure}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300"
                >
                  <Trash2 size={12} />
                  Clear Closure
                </button>
              )}
            </div>
          </div>

          {activeSampleId === "local" && basemapId === "offline" && report && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-100">
              <div className="inline-flex items-center gap-2">
                <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
                <span>
                  Local dataset isolated on Offline Grid (0 external tile requests). Ready to view on real streets?
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleBasemapChange(preferredOnlineBasemap)}
                className="px-3 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 text-emerald-100 font-semibold transition-colors"
              >
                Enable Street Basemap
              </button>
            </div>
          )}

          <div className="flex-1 min-h-[480px]">
            <MapLibreViewport
              report={report}
              closureImpact={closureImpact}
              layers={layers}
              basemapId={basemapId}
              ownershipEpoch={ownershipEpoch}
              onBasemapChange={handleBasemapChange}
              onResolvedProviderChange={handleResolvedProviderChange}
              drawMode={drawMode}
              drawSessionId={drawSessionId}
              onCompleteClosure={(zone) => void applyClosure(zone)}
              onCancelDraw={cancelDraw}
            />
          </div>

          {/* Engine Parameters + Export Bar */}
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 rounded-2xl bg-claude-surface border border-white/10 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <SlidersHorizontal size={13} className="text-claude-accent" />
                <span className="text-claude-text-muted">H3 Resolution:</span>
                {[7, 8, 9].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => void updateResolution(r)}
                    disabled={busy || !rawInput.trim()}
                    className={`px-2 py-0.5 rounded font-mono text-[11px] ${
                      config.h3_resolution === r
                        ? "bg-claude-accent text-white"
                        : "bg-white/5 text-slate-300 hover:bg-white/10"
                    }`}
                  >
                    R{r}
                  </button>
                ))}
              </div>

              <label className="flex items-center gap-2 text-claude-text-muted">
                <span>Max Speed Cap:</span>
                <select
                  value={config.max_speed_kmh}
                  onChange={(e) => void updateMaxSpeed(Number(e.target.value))}
                  disabled={busy || !rawInput.trim()}
                  className="bg-black/40 border border-white/15 rounded-lg px-2 py-1 text-white font-mono text-[11px]"
                >
                  <option value={80}>80 km/h (Strict Urban)</option>
                  <option value={120}>120 km/h (Arterial)</option>
                  <option value={180}>180 km/h (Default)</option>
                  <option value={300}>300 km/h (Rail)</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={exportGeoJson}
                disabled={!exportEnabled}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 disabled:opacity-40"
              >
                <Download size={13} />
                GeoJSON
              </button>
              <button
                type="button"
                onClick={exportOdCsv}
                disabled={!exportEnabled}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 disabled:opacity-40"
              >
                <Download size={13} />
                OD CSV
              </button>
              <button
                type="button"
                onClick={exportReportJson}
                disabled={!exportEnabled}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 disabled:opacity-40"
              >
                <Download size={13} />
                Report JSON
              </button>
            </div>
          </div>
        </div>

        {/* Right 4 Columns: Tabbed Real Analytics Inspector */}
        <aside className="col-span-12 lg:col-span-4 flex flex-col gap-3 min-h-[600px]">
          <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-claude-surface border border-white/10">
            {(
              [
                ["overview", "Stats", Activity],
                ["od", "OD & Flow", Route],
                ["hotspots", "Hotspots", Flame],
                ["closure", "Closure", AlertTriangle],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
                  activeTab === id
                    ? "bg-claude-accent text-white shadow"
                    : "text-claude-text-secondary hover:text-white hover:bg-white/5"
                }`}
              >
                <Icon size={13} />
                {label}
              </button>
            ))}
          </div>

          <div className="flex-1 rounded-2xl bg-claude-surface border border-white/10 p-4 overflow-y-auto custom-scrollbar max-h-[680px] space-y-4">
            {!report ? (
              <div className="h-64 flex flex-col items-center justify-center gap-2 text-claude-text-muted text-xs font-mono text-center px-4">
                <Cpu size={22} className={busy ? "animate-pulse text-claude-accent" : "text-slate-500"} />
                {busy
                  ? "Running cad-mob-core WASM..."
                  : "Load a bundled sample or drop a valid trajectory file to inspect metrics."}
              </div>
            ) : activeTab === "overview" ? (
              <>
                <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
                    Cleaning & Integrity Audit
                  </h3>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <AuditRow label="Raw Trips" value={report.cleaning.raw_trips} />
                    <AuditRow label="Valid Trips" value={report.cleaning.valid_trips} />
                    <AuditRow
                      label="Invalid Coords Dropped"
                      value={report.cleaning.dropped_invalid_coords}
                    />
                    <AuditRow
                      label="Duplicate Timestamps"
                      value={report.cleaning.dropped_duplicate_timestamps}
                    />
                    <AuditRow
                      label="Speed Outliers Dropped"
                      value={report.cleaning.dropped_speed_outliers}
                    />
                    <AuditRow
                      label="Short Trips Dropped"
                      value={report.cleaning.dropped_trips}
                    />
                  </div>
                </div>

                <HistogramChart
                  title="Trip Distance Distribution"
                  unit="km"
                  stats={report.distance_km_stats}
                  accentClass="bg-indigo-400"
                />
                <HistogramChart
                  title="Segment Speed Distribution"
                  unit="km/h"
                  stats={report.speed_kmh_stats}
                  accentClass="bg-cyan-400"
                />
                <HistogramChart
                  title="Trip Duration Distribution"
                  unit="s"
                  stats={report.duration_secs_stats}
                  accentClass="bg-claude-accent"
                />
              </>
            ) : activeTab === "od" ? (
              <>
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
                    Top H3 Origin-Destination Matrix ({report.od_matrix.length})
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px] font-mono">
                      <thead className="text-claude-text-muted border-b border-white/10">
                        <tr>
                          <th className="py-1.5 pr-2">Origin &rarr; Dest</th>
                          <th className="py-1.5 px-1 text-right">Trips</th>
                          <th className="py-1.5 px-1 text-right">Share</th>
                          <th className="py-1.5 pl-1 text-right">Avg km</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5">
                        {report.od_matrix.slice(0, 12).map((row) => (
                          <tr
                            key={`${row.origin_cell}-${row.destination_cell}`}
                            className="hover:bg-white/[0.03]"
                          >
                            <td className="py-1.5 pr-2 text-slate-200">
                              {row.origin_cell.slice(-6)} &rarr; {row.destination_cell.slice(-6)}
                            </td>
                            <td className="py-1.5 px-1 text-right text-white font-semibold">
                              {row.trip_count}
                            </td>
                            <td className="py-1.5 px-1 text-right text-violet-300">
                              {row.share_pct.toFixed(1)}%
                            </td>
                            <td className="py-1.5 pl-1 text-right text-slate-300">
                              {row.mean_distance_km.toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="space-y-2 pt-3 border-t border-white/10">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
                    Top Corridor Flows ({report.corridors.length})
                  </h3>
                  <div className="space-y-1.5">
                    {report.corridors.slice(0, 10).map((c) => (
                      <div
                        key={`${c.from_cell}-${c.to_cell}`}
                        className="flex items-center justify-between p-2 rounded-lg bg-white/[0.03] border border-white/5 text-[11px] font-mono"
                      >
                        <span className="text-cyan-200">
                          {c.from_cell.slice(-6)} &rarr; {c.to_cell.slice(-6)}
                        </span>
                        <span className="text-slate-300">
                          {c.traversals} trav &middot; {c.unique_trips} trips
                          {c.mean_speed_kmh !== undefined
                            ? ` · ${c.mean_speed_kmh.toFixed(1)} km/h`
                            : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : activeTab === "hotspots" ? (
              <>
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
                    H3 Spatial Hotspots (Top {Math.min(report.hotspots.length, 15)})
                  </h3>
                  <div className="space-y-2">
                    {report.hotspots.slice(0, 15).map((cell) => (
                      <div
                        key={cell.cell_id}
                        className="p-2.5 rounded-xl bg-white/[0.03] border border-white/5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-xs font-mono">
                          <span className="text-violet-200">{cell.cell_id}</span>
                          <span className="text-sky-300 font-semibold">
                            Score {cell.density_score.toFixed(1)}
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-white/5 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-claude-accent to-sky-400"
                            style={{ width: `${Math.min(100, cell.density_score)}%` }}
                          />
                        </div>
                        <div className="flex justify-between text-[10px] font-mono text-claude-text-muted">
                          <span>{cell.point_count} pts</span>
                          <span>{cell.trip_count} trips</span>
                          <span>
                            {cell.stay_count} stays
                            {cell.stay_count > 0 ? ` (${Math.round(cell.mean_dwell_secs)}s)` : ""}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {report.stay_points.length > 0 && (
                  <div className="space-y-2 pt-3 border-t border-white/10">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-white flex items-center gap-1.5">
                      <MapPin size={13} className="text-amber-400" />
                      Detected Dwell Stay-Points ({report.stay_points.length})
                    </h3>
                    <div className="space-y-1.5">
                      {report.stay_points.slice(0, 12).map((s, idx) => (
                        <div
                          key={`${s.trip_id}-${idx}`}
                          className="flex items-center justify-between p-2 rounded-lg bg-amber-500/5 border border-amber-500/15 text-[11px] font-mono"
                        >
                          <span className="text-amber-200 truncate max-w-[150px]">{s.trip_id}</span>
                          <span className="text-slate-300">
                            {formatDuration(s.duration_secs)} ({s.point_count} pts)
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : !closureImpact ? (
              <div className="py-10 px-4 text-center space-y-4">
                <AlertTriangle size={28} className="mx-auto text-orange-400" />
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-white">
                    Deterministic Zone-Closure Engine
                  </h3>
                  <p className="text-xs text-claude-text-secondary leading-relaxed">
                    Select a preset corridor closure above or draw a custom bounding box / polygon
                    directly on the map to compute exact affected trips, impacted OD pairs,
                    geometric detour deltas, and corridor redistribution from the loaded traces.
                  </p>
                </div>
                {activeSampleObj && (
                  <button
                    type="button"
                    onClick={() => void applyClosure(activeSampleObj.presetClosure)}
                    className="px-4 py-2 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-xs font-semibold text-red-100 transition-colors"
                  >
                    Run Preset: {activeSampleObj.presetClosureLabel}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-red-300">
                    Zone-Closure Impact Report
                  </h3>
                  {closureMs !== null && (
                    <span className="text-[10px] font-mono text-emerald-300">
                      {closureMs.toFixed(1)} ms WASM
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <ImpactMetric
                    label="Affected Trips"
                    value={`${closureImpact.affected_trips} / ${closureImpact.total_trips}`}
                    accent="text-rose-300"
                    sub={`${closureImpact.affected_share_pct.toFixed(1)}% of loaded trips`}
                  />
                  <ImpactMetric
                    label="Detour Distance Delta"
                    value={`+${closureImpact.detour_delta_km.toFixed(2)} km`}
                    accent="text-emerald-300"
                    sub={`+${closureImpact.detour_overhead_pct.toFixed(1)}% vs baseline`}
                  />
                  <ImpactMetric
                    label="Baseline Affected"
                    value={`${closureImpact.baseline_affected_distance_km.toFixed(2)} km`}
                    sub={`Detour total ${closureImpact.detour_distance_km.toFixed(2)} km`}
                  />
                  <ImpactMetric
                    label="Blocked H3 Cells"
                    value={String(closureImpact.blocked_cells.length)}
                    sub={`${closureImpact.impacted_od_pairs.length} OD pairs impacted`}
                  />
                </div>

                <div className="space-y-1.5">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-white">
                    Impacted OD Pairs
                  </h4>
                  {closureImpact.impacted_od_pairs.length === 0 ? (
                    <p className="text-xs text-claude-text-muted">
                      No loaded trips intersect this closure zone.
                    </p>
                  ) : (
                    closureImpact.impacted_od_pairs.slice(0, 8).map((od) => (
                      <div
                        key={`${od.origin_cell}-${od.destination_cell}`}
                        className="flex items-center justify-between p-2 rounded-lg bg-rose-500/5 border border-rose-500/15 text-[11px] font-mono"
                      >
                        <span className="text-slate-200">
                          {od.origin_cell.slice(-6)} &rarr; {od.destination_cell.slice(-6)}
                        </span>
                        <span className="text-rose-200">
                          {od.affected_trips}/{od.total_trips} (+{od.mean_detour_delta_km.toFixed(2)}{" "}
                          km)
                        </span>
                      </div>
                    ))
                  )}
                </div>

                <div className="space-y-1.5 pt-2 border-t border-white/10">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-white">
                    Corridor Flow Redistribution
                  </h4>
                  <div className="space-y-1">
                    {closureImpact.corridor_redistribution.slice(0, 10).map((row) => (
                      <div
                        key={`${row.from_cell}-${row.to_cell}`}
                        className="flex items-center justify-between p-2 rounded-lg bg-white/[0.03] border border-white/5 text-[11px] font-mono"
                      >
                        <span className="text-slate-300">
                          {row.from_cell.slice(-6)} &rarr; {row.to_cell.slice(-6)}
                        </span>
                        <span
                          className={
                            row.delta > 0
                              ? "text-amber-300 font-semibold"
                              : "text-rose-400 font-semibold"
                          }
                        >
                          {row.baseline_traversals} &rarr; {row.post_closure_traversals} (
                          {row.delta > 0 ? `+${row.delta}` : row.delta})
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </aside>
      </section>

      <footer className="text-[11px] text-claude-text-muted font-mono flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/5">
        <span>
          {activeSampleObj
            ? activeSampleObj.attribution
            : "Local browser dataset (zero server upload)"}
        </span>
        <span>
          Basemap: {resolvedProvider.name}
          {resolvedProvider.isFallback ? " (Auto-Fallback)" : ""} &middot; Compute: Rust
          cad-mob-core WASM
        </span>
      </footer>
    </main>
  );
}

function KpiCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl bg-claude-surface border border-white/10 px-3.5 py-3 space-y-1">
      <div className="text-[10px] font-mono uppercase tracking-wider text-claude-text-muted">
        {label}
      </div>
      <div className="text-lg sm:text-xl font-bold text-white font-mono truncate">{value}</div>
      {sub && <div className="text-[11px] text-claude-text-secondary truncate">{sub}</div>}
    </div>
  );
}

function AuditRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center justify-between py-1 px-2 rounded bg-black/25">
      <span className="text-claude-text-secondary">{label}</span>
      <span className="font-mono font-semibold text-white">{value.toLocaleString()}</span>
    </div>
  );
}

function ImpactMetric({
  label,
  value,
  sub,
  accent = "text-white",
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
}) {
  return (
    <div className="rounded-xl bg-black/30 border border-white/10 p-3 space-y-0.5">
      <div className="text-[10px] font-mono uppercase text-claude-text-muted">{label}</div>
      <div className={`text-base font-bold font-mono ${accent}`}>{value}</div>
      {sub && <div className="text-[10px] text-claude-text-secondary">{sub}</div>}
    </div>
  );
}
