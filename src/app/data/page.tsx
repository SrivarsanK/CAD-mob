"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Cpu, Database, FileText, Play, Upload } from "lucide-react";
import { BUNDLED_SAMPLES, formatDatasetLabel } from "@/lib/datasets/catalog";
import { analyzeTrajectoriesWasm } from "@/lib/wasm/client";
import type { AnalysisReport, DatasetFormat } from "@/lib/wasm/types";

const SAMPLE_SNIPPETS: Record<string, { label: string; format: DatasetFormat; payload: string }> = {
  gtfs_stop_times: {
    label: "GTFS stop_times.txt (with post-midnight trip)",
    format: "gtfs_stop_times",
    payload: [
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_lat,stop_lon",
      "NIGHT_OWL_1,24:05:00,24:05:30,PENN_STA,1,40.7505,-73.9935",
      "NIGHT_OWL_1,24:11:00,24:11:30,HERALD_SQ,2,40.7484,-73.9878",
      "NIGHT_OWL_1,24:18:00,24:18:30,GRAND_CTL,3,40.7527,-73.9772",
      "NIGHT_OWL_1,24:25:00,24:25:30,UN_PLAZA,4,40.7501,-73.9682",
    ].join("\n"),
  },
  geojson: {
    label: "GeoJSON LineString with outlier point",
    format: "geo_json",
    payload: JSON.stringify(
      {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: {
              trip_id: "sample-clean-check",
              timestamps: [1735000000, 1735000030, 1735000060, 1735000090, 1735000120],
            },
            geometry: {
              type: "LineString",
              coordinates: [
                [-8.622, 41.15],
                [-8.618, 41.151],
                [-6.5, 42.9], // Intentional teleport outlier (>180 km/h) dropped by cleaner
                [-8.614, 41.152],
                [-8.61, 41.153],
              ],
            },
          },
        ],
      },
      null,
      2,
    ),
  },
};

export default function DataSandboxPage() {
  const [payload, setPayload] = useState<string>(SAMPLE_SNIPPETS.gtfs_stop_times.payload);
  const [format, setFormat] = useState<DatasetFormat>("auto");
  const [sourceName, setSourceName] = useState<string>(SAMPLE_SNIPPETS.gtfs_stop_times.label);
  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  const requestGenRef = useRef<number>(0);

  const runValidation = async (text = payload, fmt = format) => {
    const gen = ++requestGenRef.current;
    setBusy(true);
    setError(null);
    setReport(null);
    setElapsedMs(null);

    try {
      const res = await analyzeTrajectoriesWasm(text, { format: fmt });
      if (gen !== requestGenRef.current) return;
      setReport(res.data);
      setElapsedMs(res.elapsedMs);
    } catch (err) {
      if (gen !== requestGenRef.current) return;
      setReport(null);
      setElapsedMs(null);
      setError(err instanceof Error ? err.message : "WASM parser failed.");
    } finally {
      if (gen === requestGenRef.current) {
        setBusy(false);
      }
    }
  };

  const inspectBundled = async (path: string, name: string, fmt: DatasetFormat) => {
    const gen = ++requestGenRef.current;
    setBusy(true);
    setError(null);
    setReport(null);
    setElapsedMs(null);
    setSourceName(name);
    setFormat(fmt);

    try {
      const res = await fetch(path);
      if (!res.ok) throw new Error(`Failed to fetch ${path} (${res.status})`);
      const text = await res.text();
      if (gen !== requestGenRef.current) return;

      // Store the complete sample text so re-running Parse & Audit always analyzes identical data.
      setPayload(text);
      const analysis = await analyzeTrajectoriesWasm(text, { format: fmt });
      if (gen !== requestGenRef.current) return;

      setReport(analysis.data);
      setElapsedMs(analysis.elapsedMs);
    } catch (err) {
      if (gen !== requestGenRef.current) return;
      setReport(null);
      setElapsedMs(null);
      setError(err instanceof Error ? err.message : "Failed to inspect sample.");
    } finally {
      if (gen === requestGenRef.current) {
        setBusy(false);
      }
    }
  };

  return (
    <main className="v2-root min-h-screen pt-24 px-4 sm:px-6 pb-16 max-w-6xl mx-auto space-y-8">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider text-violet-300">
            <Database size={14} />
            Local-First Parser &amp; Cleaning Diagnostics
          </div>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight claude-gradient-text">
            Dataset Format Sandbox
          </h1>
          <p className="text-sm text-claude-text-secondary max-w-2xl">
            Validate GeoJSON, Porto Taxi CSV, Beijing T-Drive TXT, or GTFS{" "}
            <code className="font-mono text-white">shapes.txt</code> /{" "}
            <code className="font-mono text-white">stop_times.txt</code> locally in Rust WASM and
            inspect exact cleaning counts before exploring in the map studio.
          </p>
        </div>
        <Link
          href="/studio"
          className="px-4 py-2 rounded-xl bg-claude-accent hover:bg-claude-accent/90 text-xs font-semibold text-white shrink-0 transition-colors"
        >
          Open Interactive Studio &rarr;
        </Link>
      </header>

      {/* Bundled Samples Quick Inspect */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {BUNDLED_SAMPLES.map((sample) => (
          <button
            key={sample.id}
            type="button"
            onClick={() => void inspectBundled(sample.path, sample.name, sample.format)}
            className="text-left rounded-2xl bg-claude-surface hover:bg-claude-surface-light border border-white/10 hover:border-claude-accent/40 p-4 space-y-1.5 transition-all"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-white truncate">{sample.city}</span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-claude-accent/15 text-violet-200">
                {sample.formatLabel.split(" ")[0]}
              </span>
            </div>
            <p className="text-[11px] text-claude-text-secondary line-clamp-2">
              {sample.description}
            </p>
          </button>
        ))}
      </section>

      {/* Interactive Parser Sandbox */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-2xl bg-claude-surface border border-white/10 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="dataset-payload-editor"
              className="flex items-center gap-2 text-xs font-semibold text-white"
            >
              <FileText size={15} className="text-claude-accent" />
              <span>Dataset Payload ({sourceName})</span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const s = SAMPLE_SNIPPETS.gtfs_stop_times;
                  setSourceName(s.label);
                  setPayload(s.payload);
                  setFormat("auto");
                }}
                className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-slate-200"
              >
                GTFS stop_times Snippet
              </button>
              <button
                type="button"
                onClick={() => {
                  const s = SAMPLE_SNIPPETS.geojson;
                  setSourceName(s.label);
                  setPayload(s.payload);
                  setFormat("auto");
                }}
                className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-slate-200"
              >
                Outlier GeoJSON Snippet
              </button>
              <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 text-[11px] text-white cursor-pointer">
                <Upload size={12} />
                Upload File
                <input
                  type="file"
                  accept=".csv,.txt,.geojson,.json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const text = await file.text();
                    setSourceName(`Local File: ${file.name}`);
                    setPayload(text);
                    setFormat("auto");
                    await runValidation(text, "auto");
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
          </div>

          <textarea
            id="dataset-payload-editor"
            aria-label="Trajectory dataset payload editor"
            value={payload}
            onChange={(e) => setPayload(e.target.value)}
            rows={13}
            spellCheck={false}
            className="w-full rounded-xl bg-black/50 border border-white/10 p-3 font-mono text-base sm:text-xs text-slate-200 focus:outline-none focus:border-claude-accent"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs text-claude-text-secondary">
              Format:
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as DatasetFormat)}
                className="rounded-lg bg-black/40 border border-white/15 px-2.5 py-1.5 font-mono text-base sm:text-xs text-white"
              >
                <option value="auto">Auto-Detect</option>
                <option value="geo_json">GeoJSON</option>
                <option value="porto_csv">Porto CSV</option>
                <option value="t_drive_csv">T-Drive CSV/TXT</option>
                <option value="gtfs_shapes">GTFS shapes.txt</option>
                <option value="gtfs_stop_times">GTFS stop_times.txt</option>
              </select>
            </label>

            <button
              type="button"
              onClick={() => void runValidation()}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-claude-accent hover:bg-claude-accent/90 text-xs font-semibold text-white disabled:opacity-50"
            >
              <Play size={13} />
              {busy ? "Running WASM..." : "Parse & Audit in Rust WASM"}
            </button>
          </div>
        </div>

        {/* Diagnostics Output */}
        <div className="lg:col-span-5 rounded-2xl bg-claude-surface border border-white/10 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Cpu size={15} className="text-emerald-400" />
              WASM Parser Diagnostics
            </h2>
            {elapsedMs !== null && (
              <span className="text-xs font-mono text-emerald-300">{elapsedMs.toFixed(2)} ms</span>
            )}
          </div>

          {error && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200 flex items-start gap-2">
              <AlertTriangle size={15} className="text-red-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!report && !error && (
            <p className="text-xs text-claude-text-muted leading-relaxed">
              Click any bundled sample card or run the parser on the editor contents to inspect
              exact parsed trip counts, coordinate cleaning drops, speed bounds, and H3 spatial
              coverage.
            </p>
          )}

          {report && (
            <div className="space-y-3 text-xs">
              <div className="flex items-center gap-2 text-emerald-300 font-medium">
                <CheckCircle2 size={15} />
                Detected {formatDatasetLabel(report.detected_format)} cleanly
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono">
                <MetricBox label="Valid Trips" value={report.cleaning.valid_trips} />
                <MetricBox label="Valid Points" value={report.cleaning.valid_points} />
                <MetricBox
                  label="Invalid Coords Dropped"
                  value={report.cleaning.dropped_invalid_coords}
                />
                <MetricBox
                  label="Speed Outliers Dropped"
                  value={report.cleaning.dropped_speed_outliers}
                />
                <MetricBox
                  label="Total Distance (km)"
                  value={report.total_distance_km.toFixed(2)}
                />
                <MetricBox label="Unique H3 Cells" value={report.unique_cells} />
                <MetricBox label="OD Matrix Pairs" value={report.od_matrix.length} />
                <MetricBox label="Stay-Points" value={report.stay_points.length} />
              </div>

              <div className="rounded-xl bg-black/30 border border-white/5 p-3 font-mono text-[11px] text-slate-300 space-y-1">
                <div className="text-claude-text-muted uppercase text-[10px]">Spatial Bounds</div>
                <div>
                  lon: [{report.bounds.min_lon.toFixed(4)}, {report.bounds.max_lon.toFixed(4)}]
                </div>
                <div>
                  lat: [{report.bounds.min_lat.toFixed(4)}, {report.bounds.max_lat.toFixed(4)}]
                </div>
              </div>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

function MetricBox({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-lg bg-black/30 border border-white/5 px-3 py-2">
      <div className="text-[10px] text-claude-text-muted uppercase">{label}</div>
      <div className="text-sm font-bold text-white">{value}</div>
    </div>
  );
}
