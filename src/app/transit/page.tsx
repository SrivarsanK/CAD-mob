"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Cpu, Radio, RefreshCw, ShieldCheck, Train } from "lucide-react";
import { PUBLIC_GTFS_RT_PRESETS } from "@/lib/transit/feeds";
import type { GtfsRtTripUpdate, GtfsRtVehicle } from "@/lib/wasm/types";

interface TransitApiResponse {
  status: "live" | "offline_snapshot" | "error";
  source?: string;
  feedUrl?: string;
  decodeMs?: number;
  bytes?: number;
  fetchedAt?: string;
  notice?: string;
  error?: string;
  data?: {
    version?: string | null;
    timestamp?: number | null;
    vehicleCount: number;
    tripUpdateCount: number;
    vehicles: GtfsRtVehicle[];
    tripUpdates: GtfsRtTripUpdate[];
  };
}

const MAX_DISPLAYED_ROWS = 40;

export default function TransitPage() {
  const [selectedPreset, setSelectedPreset] = useState<string>(PUBLIC_GTFS_RT_PRESETS[0].id);
  const [customUrl, setCustomUrl] = useState<string>("");
  const [result, setResult] = useState<TransitApiResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef<number>(0);

  const startRequest = useCallback(async (query: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++requestIdRef.current;

    try {
      const res = await fetch(`/api/transit?${query}`, { signal: controller.signal });
      const json = (await res.json()) as TransitApiResponse;
      if (reqId !== requestIdRef.current) return;
      setResult(json);
      setLoading(false);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (reqId !== requestIdRef.current) return;
      setResult({ status: "error", error: "Failed to contact /api/transit endpoint." });
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++requestIdRef.current;

    fetch(`/api/transit?preset=${encodeURIComponent(PUBLIC_GTFS_RT_PRESETS[0].id)}`, {
      signal: controller.signal,
    })
      .then((res) => res.json() as Promise<TransitApiResponse>)
      .then((json) => {
        if (reqId !== requestIdRef.current) return;
        setResult(json);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (reqId !== requestIdRef.current) return;
        setResult({ status: "error", error: "Failed to contact /api/transit endpoint." });
        setLoading(false);
      });

    return () => {
      controller.abort();
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    };
  }, []);

  const triggerFeedLoad = (query: string) => {
    setLoading(true);
    void startRequest(query);
  };

  const handleSelectPreset = (presetId: string) => {
    setCustomUrl("");
    setSelectedPreset(presetId);
    triggerFeedLoad(`preset=${encodeURIComponent(presetId)}`);
  };

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customUrl.trim()) return;
    triggerFeedLoad(`url=${encodeURIComponent(customUrl.trim())}`);
  };

  const displayedVehicles = result?.data?.vehicles.slice(0, MAX_DISPLAYED_ROWS) ?? [];
  const displayedUpdates = result?.data?.tripUpdates.slice(0, MAX_DISPLAYED_ROWS) ?? [];

  return (
    <main className="v2-root min-h-screen pt-24 px-4 sm:px-6 pb-16 max-w-6xl mx-auto space-y-6">
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider text-violet-300">
            <Radio size={14} />
            Pure-Rust Protobuf Decoder (cad-mob-core WASM)
          </div>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight claude-gradient-text">
            GTFS-Realtime Feed Inspector
          </h1>
          <p className="text-sm text-claude-text-secondary max-w-2xl">
            Fetches public HTTPS GTFS-Realtime protobuf feeds through a DNS-pinned, SSRF-hardened
            proxy and decodes binary <code className="font-mono text-white">FeedMessage</code>{" "}
            frames in safe Rust WebAssembly without{" "}
            <code className="font-mono text-white">protobufjs</code>.
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            triggerFeedLoad(
              customUrl.trim()
                ? `url=${encodeURIComponent(customUrl.trim())}`
                : `preset=${encodeURIComponent(selectedPreset)}`,
            )
          }
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white shrink-0"
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          Refresh Feed
        </button>
      </header>

      {/* Preset Selector + SSRF-Checked Custom HTTPS Input */}
      <section className="rounded-2xl bg-claude-surface border border-white/10 p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {PUBLIC_GTFS_RT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => handleSelectPreset(preset.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                !customUrl && selectedPreset === preset.id
                  ? "bg-claude-accent text-white border-claude-accent"
                  : "bg-white/[0.04] text-claude-text-secondary border-white/10 hover:text-white"
              }`}
            >
              {preset.name} ({preset.city})
            </button>
          ))}
        </div>

        <form onSubmit={handleCustomSubmit} className="flex flex-col sm:flex-row gap-2">
          <label htmlFor="custom-gtfs-rt-url" className="sr-only">
            Custom public HTTPS GTFS-RT protobuf URL
          </label>
          <input
            id="custom-gtfs-rt-url"
            type="url"
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder="Custom public HTTPS GTFS-RT .pb URL (private/loopback/metadata IPs blocked)"
            className="flex-1 rounded-xl bg-black/40 border border-white/15 px-3.5 py-2 text-base sm:text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-claude-accent"
          />
          <button
            type="submit"
            disabled={loading || !customUrl.trim()}
            className="px-4 py-2 rounded-xl bg-claude-accent hover:bg-claude-accent/90 text-xs font-semibold text-white disabled:opacity-40"
          >
            Decode Feed
          </button>
        </form>
      </section>

      {/* Status Banner */}
      {result && result.status === "error" && (
        <div
          role="alert"
          className="flex items-center gap-2.5 p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200"
        >
          <AlertTriangle size={16} className="text-red-400 shrink-0" />
          <span>{result.error}</span>
        </div>
      )}

      {result && result.status === "offline_snapshot" && (
        <div className="flex items-start gap-2.5 p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-100">
          <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Offline Sample Snapshot (Not Live Telemetry)</div>
            <div className="text-amber-200/80">{result.notice}</div>
          </div>
        </div>
      )}

      {result && result.data && (
        <>
          <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard
              label="Feed Status"
              value={result.status === "live" ? "LIVE HTTPS" : "OFFLINE SNAPSHOT"}
              accent={result.status === "live" ? "text-emerald-300" : "text-amber-300"}
            />
            <StatCard label="Vehicles Decoded" value={result.data.vehicleCount.toLocaleString()} />
            <StatCard
              label="Trip Updates"
              value={result.data.tripUpdateCount.toLocaleString()}
            />
            <StatCard
              label="Rust WASM Decode"
              value={
                result.decodeMs !== undefined && result.bytes
                  ? `${result.decodeMs.toFixed(1)} ms (${(result.bytes / 1024).toFixed(1)} KB)`
                  : "Snapshot"
              }
            />
          </section>

          <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Vehicle Positions */}
            <div className="rounded-2xl bg-claude-surface border border-white/10 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Train size={15} className="text-claude-accent" />
                  Vehicle Positions ({displayedVehicles.length} of {result.data.vehicles.length}{" "}
                  shown)
                </h2>
                <span className="text-[10px] font-mono text-claude-text-muted">
                  {result.data.version ? `GTFS-RT v${result.data.version}` : "GTFS-RT"}
                </span>
              </div>

              {displayedVehicles.length === 0 ? (
                <p className="text-xs text-claude-text-muted">
                  This feed contains no vehicle position entities (try a VehiclePositions feed).
                </p>
              ) : (
                <div className="max-h-96 overflow-y-auto custom-scrollbar divide-y divide-white/5 text-xs font-mono">
                  {displayedVehicles.map((v) => (
                    <div key={v.entity_id} className="py-2 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-white font-semibold truncate">
                          Route {v.route_id ?? "N/A"} &middot;{" "}
                          {v.label ?? v.vehicle_id ?? v.entity_id}
                        </div>
                        <div className="text-[11px] text-claude-text-muted">
                          {v.latitude.toFixed(4)}, {v.longitude.toFixed(4)}
                        </div>
                      </div>
                      <div className="text-right text-[11px] text-cyan-300 shrink-0">
                        {v.speed_mps != null ? `${(v.speed_mps * 3.6).toFixed(1)} km/h` : "N/A"}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Trip Updates */}
            <div className="rounded-2xl bg-claude-surface border border-white/10 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Cpu size={15} className="text-sky-400" />
                  Trip Updates ({displayedUpdates.length} of {result.data.tripUpdates.length} shown)
                </h2>
                <span className="inline-flex items-center gap-1 text-[10px] font-mono text-emerald-300">
                  <ShieldCheck size={12} />
                  DNS-Pinned SSRF Guard
                </span>
              </div>

              {displayedUpdates.length === 0 ? (
                <p className="text-xs text-claude-text-muted">
                  This feed contains no trip update entities (try a TripUpdates or combined feed).
                </p>
              ) : (
                <div className="max-h-96 overflow-y-auto custom-scrollbar divide-y divide-white/5 text-xs font-mono">
                  {displayedUpdates.map((tu) => {
                    const delay = tu.arrival_delay_secs;
                    return (
                      <div
                        key={tu.entity_id}
                        className="py-2 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-white font-semibold truncate">
                            Route {tu.route_id ?? "N/A"} &middot; Trip {tu.trip_id ?? tu.entity_id}
                          </div>
                          <div className="text-[11px] text-claude-text-muted">
                            Stop: {tu.stop_id ?? "N/A"}
                          </div>
                        </div>
                        {delay == null ? (
                          <span className="text-[11px] text-claude-text-muted shrink-0">
                            Delay unavailable
                          </span>
                        ) : (
                          <span
                            className={`text-[11px] font-semibold shrink-0 ${
                              delay > 60
                                ? "text-rose-300"
                                : delay < -30
                                  ? "text-sky-300"
                                  : "text-emerald-300"
                            }`}
                          >
                            {delay > 0 ? `+${delay}s` : delay < 0 ? `${delay}s` : "On time"}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </main>
  );
}

function StatCard({
  label,
  value,
  accent = "text-white",
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div className="rounded-xl bg-claude-surface border border-white/10 p-3.5 space-y-1">
      <div className="text-[10px] font-mono uppercase tracking-wider text-claude-text-muted">
        {label}
      </div>
      <div className={`text-base font-bold font-mono ${accent}`}>{value}</div>
    </div>
  );
}
