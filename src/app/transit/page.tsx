"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Cpu, MapPin, Radio, RefreshCw, ShieldCheck, Train } from "lucide-react";
import TransitMapViewport from "@/components/transit/TransitMapViewport";
import { type BasemapId, DEFAULT_BASEMAP_ID } from "@/lib/map/basemaps";
import { normalizeTransitVehicles, routeAccentColor } from "@/lib/map/geometry";
import { isCustomFeedAuthorized, PUBLIC_GTFS_RT_PRESETS } from "@/lib/transit/feeds";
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

type DisplayedFeed =
  | { kind: "preset"; presetId: string }
  | { kind: "custom"; url: string };

const MAX_DISPLAYED_ROWS = 40;

const PRESET_CENTERS: Record<string, [number, number]> = {
  "mbta-vehicles": [-71.062, 42.356],
  "mbta-trips": [-71.062, 42.356],
  "mta-ace": [-73.988, 40.742],
};

export default function TransitPage() {
  const [selectedPreset, setSelectedPreset] = useState<string>(PUBLIC_GTFS_RT_PRESETS[0].id);
  const [customUrl, setCustomUrl] = useState<string>("");
  const [displayedFeed, setDisplayedFeed] = useState<DisplayedFeed>({
    kind: "preset",
    presetId: PUBLIC_GTFS_RT_PRESETS[0].id,
  });
  // Online-tile consent is strictly scoped to one exact custom feed URL, never a global boolean.
  const [authorizedCustomUrl, setAuthorizedCustomUrl] = useState<string | null>(null);
  const [ownershipEpoch, setOwnershipEpoch] = useState<number>(0);
  const [result, setResult] = useState<TransitApiResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [basemapId, setBasemapId] = useState<BasemapId>(DEFAULT_BASEMAP_ID);
  const [preferredOnlineBasemap, setPreferredOnlineBasemap] = useState<BasemapId>(DEFAULT_BASEMAP_ID);
  const [selectedVehicleKey, setSelectedVehicleKey] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef<number>(0);
  const basemapUserChangeSeqRef = useRef<number>(0);
  const preferredOnlineBasemapRef = useRef<BasemapId>(DEFAULT_BASEMAP_ID);
  const displayedFeedRef = useRef<DisplayedFeed>(displayedFeed);
  const authorizedCustomUrlRef = useRef<string | null>(null);

  const handleBasemapChange = useCallback((nextId: BasemapId) => {
    basemapUserChangeSeqRef.current += 1;
    setBasemapId(nextId);
    if (nextId !== "offline") {
      preferredOnlineBasemapRef.current = nextId;
      setPreferredOnlineBasemap(nextId);
      // Bind consent strictly to the currently displayed custom feed URL (never an unsubmitted draft URL).
      if (displayedFeedRef.current.kind === "custom") {
        authorizedCustomUrlRef.current = displayedFeedRef.current.url;
        setAuthorizedCustomUrl(displayedFeedRef.current.url);
      }
    } else if (displayedFeedRef.current.kind === "custom") {
      authorizedCustomUrlRef.current = null;
      setAuthorizedCustomUrl(null);
    }
  }, []);

  const handleCustomTilePermissionChange = (checked: boolean) => {
    const targetUrl =
      customUrl.trim() ||
      (displayedFeedRef.current.kind === "custom" ? displayedFeedRef.current.url : "");
    if (checked && targetUrl) {
      authorizedCustomUrlRef.current = targetUrl;
      setAuthorizedCustomUrl(targetUrl);
      // If granting consent to a different draft URL replaces the displayed custom feed's grant,
      // immediately enforce Offline Grid for the still-displayed feed too.
      if (
        displayedFeedRef.current.kind === "custom" &&
        displayedFeedRef.current.url !== targetUrl
      ) {
        basemapUserChangeSeqRef.current += 1;
        setBasemapId("offline");
      }
    } else {
      authorizedCustomUrlRef.current = null;
      setAuthorizedCustomUrl(null);
      if (displayedFeedRef.current.kind === "custom") {
        basemapUserChangeSeqRef.current += 1;
        setBasemapId("offline");
      }
    }
  };

  const handleCustomUrlInputChange = (nextVal: string) => {
    setCustomUrl(nextVal);
    const trimmed = nextVal.trim();
    // Editing the custom URL revokes any prior feed's online-tile permission AND enforces Offline Grid
    // immediately if a custom feed is currently displayed online, keeping UI state truthful.
    if (authorizedCustomUrlRef.current !== null && trimmed !== authorizedCustomUrlRef.current) {
      authorizedCustomUrlRef.current = null;
      setAuthorizedCustomUrl(null);
      if (displayedFeedRef.current.kind === "custom") {
        basemapUserChangeSeqRef.current += 1;
        setBasemapId("offline");
      }
    }
  };

  const startRequest = useCallback(
    async (
      query: string,
      targetFeed: DisplayedFeed,
      options?: {
        expectedBasemapSeq?: number;
        restoreOnlineForPreset?: boolean;
      },
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const reqId = ++requestIdRef.current;

      try {
        const res = await fetch(`/api/transit?${query}`, { signal: controller.signal });
        const json = (await res.json()) as TransitApiResponse;
        if (reqId !== requestIdRef.current) return;

        displayedFeedRef.current = targetFeed;
        setDisplayedFeed(targetFeed);

        if (targetFeed.kind === "custom") {
          // Verify live URL-bound consent at response adoption time.
          const isAuthorized = isCustomFeedAuthorized(
            authorizedCustomUrlRef.current,
            targetFeed.url,
          );
          if (!isAuthorized) {
            setBasemapId("offline");
          } else if (
            options?.expectedBasemapSeq === undefined ||
            basemapUserChangeSeqRef.current === options.expectedBasemapSeq
          ) {
            setBasemapId(preferredOnlineBasemapRef.current);
          }
        } else if (
          options?.restoreOnlineForPreset &&
          (options.expectedBasemapSeq === undefined ||
            basemapUserChangeSeqRef.current === options.expectedBasemapSeq)
        ) {
          setBasemapId(preferredOnlineBasemapRef.current);
        }

        setResult(json);
        setSelectedVehicleKey(null);
        setLoading(false);
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (reqId !== requestIdRef.current) return;
        setResult({ status: "error", error: "Failed to contact /api/transit endpoint." });
        setSelectedVehicleKey(null);
        setLoading(false);
      }
    },
    [],
  );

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
        setSelectedVehicleKey(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (reqId !== requestIdRef.current) return;
        setResult({ status: "error", error: "Failed to contact /api/transit endpoint." });
        setSelectedVehicleKey(null);
        setLoading(false);
      });

    return () => {
      controller.abort();
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    };
  }, []);

  const triggerFeedLoad = (
    query: string,
    targetFeed: DisplayedFeed,
    options?: {
      expectedBasemapSeq?: number;
      restoreOnlineForPreset?: boolean;
    },
  ) => {
    setLoading(true);
    void startRequest(query, targetFeed, options);
  };

  const handleSelectPreset = (presetId: string) => {
    const basemapSeqAtStart = basemapUserChangeSeqRef.current;
    const leavingCustom = displayedFeedRef.current.kind === "custom";
    const nextFeed: DisplayedFeed = { kind: "preset", presetId };
    setCustomUrl("");
    setSelectedPreset(presetId);
    displayedFeedRef.current = nextFeed;
    setDisplayedFeed(nextFeed);
    setSelectedVehicleKey(null);

    if (leavingCustom) {
      // Clear stale custom fleet geometry and increment ownershipEpoch so the map snaps
      // synchronously to the public preset center even if the outgoing custom feed was online.
      setResult(null);
      authorizedCustomUrlRef.current = null;
      setAuthorizedCustomUrl(null);
      setOwnershipEpoch((n) => n + 1);
    }

    triggerFeedLoad(`preset=${encodeURIComponent(presetId)}`, nextFeed, {
      expectedBasemapSeq: basemapSeqAtStart,
      restoreOnlineForPreset: true,
    });
  };

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customUrl.trim();
    if (!trimmed) return;
    const basemapSeqAtStart = basemapUserChangeSeqRef.current;
    const targetFeed: DisplayedFeed = { kind: "custom", url: trimmed };
    const prevFeed = displayedFeedRef.current;
    const ownershipChanged =
      prevFeed.kind !== "custom" || prevFeed.url !== trimmed;

    displayedFeedRef.current = targetFeed;
    setDisplayedFeed(targetFeed);
    setResult(null);
    setSelectedVehicleKey(null);

    if (ownershipChanged) {
      setOwnershipEpoch((n) => n + 1);
    }

    if (!isCustomFeedAuthorized(authorizedCustomUrlRef.current, trimmed)) {
      authorizedCustomUrlRef.current = null;
      setAuthorizedCustomUrl(null);
      setBasemapId("offline");
    }

    triggerFeedLoad(`url=${encodeURIComponent(trimmed)}`, targetFeed, {
      expectedBasemapSeq: basemapSeqAtStart,
    });
  };

  // Refresh Active Feed always reloads the currently displayed feed (preset or custom).
  // Submitting a newly typed custom URL is handled explicitly by Decode Feed.
  const handleRefresh = () => {
    if (displayedFeed.kind === "custom") {
      const targetUrl = displayedFeed.url;
      const basemapSeqAtStart = basemapUserChangeSeqRef.current;
      if (!isCustomFeedAuthorized(authorizedCustomUrlRef.current, targetUrl)) {
        setBasemapId("offline");
      }
      triggerFeedLoad(`url=${encodeURIComponent(targetUrl)}`, displayedFeed, {
        expectedBasemapSeq: basemapSeqAtStart,
      });
    } else {
      setSelectedPreset(displayedFeed.presetId);
      triggerFeedLoad(`preset=${encodeURIComponent(displayedFeed.presetId)}`, displayedFeed);
    }
  };

  const isCustomFeedDisplayed = displayedFeed.kind === "custom";
  // Derive the effective basemap directly from the displayed custom feed's own URL authorization
  // so no grant replacement or state transition can ever leave an unauthorized custom fleet online.
  const effectiveBasemapId: BasemapId =
    displayedFeed.kind === "custom" &&
    !isCustomFeedAuthorized(authorizedCustomUrl, displayedFeed.url)
      ? "offline"
      : basemapId;
  const checkboxTargetUrl =
    customUrl.trim() || (displayedFeed.kind === "custom" ? displayedFeed.url : "");
  const isCheckboxChecked = isCustomFeedAuthorized(authorizedCustomUrl, checkboxTargetUrl);
  const indexedVehicles = useMemo(
    () => normalizeTransitVehicles(result?.data?.vehicles ?? []),
    [result?.data?.vehicles],
  );
  const displayedVehicles = indexedVehicles.slice(0, MAX_DISPLAYED_ROWS);
  const displayedUpdates = result?.data?.tripUpdates.slice(0, MAX_DISPLAYED_ROWS) ?? [];
  const defaultCenter = PRESET_CENTERS[selectedPreset] ?? [-71.062, 42.356];
  const feedKey = `${result?.feedUrl ?? selectedPreset}:${result?.fetchedAt ?? ""}`;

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
            proxy, decodes binary <code className="font-mono text-white">FeedMessage</code> frames
            in safe Rust WebAssembly, and plots live vehicle telemetry on an interactive map.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={loading}
          title={
            displayedFeed.kind === "custom"
              ? `Reload currently displayed custom feed (${displayedFeed.url})`
              : "Reload currently displayed preset feed"
          }
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white shrink-0"
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          Refresh Active Feed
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
                !isCustomFeedDisplayed && selectedPreset === preset.id
                  ? "bg-claude-accent text-white border-claude-accent"
                  : "bg-white/[0.04] text-claude-text-secondary border-white/10 hover:text-white"
              }`}
            >
              {preset.name} ({preset.city})
            </button>
          ))}
        </div>

        <form onSubmit={handleCustomSubmit} className="space-y-2.5">
          <div className="flex flex-col sm:flex-row gap-2">
            <label htmlFor="custom-gtfs-rt-url" className="sr-only">
              Custom public HTTPS GTFS-RT protobuf URL
            </label>
            <input
              id="custom-gtfs-rt-url"
              type="url"
              value={customUrl}
              onChange={(e) => handleCustomUrlInputChange(e.target.value)}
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
          </div>
          <label className="inline-flex items-center gap-2 text-[11px] text-claude-text-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={isCheckboxChecked}
              disabled={!checkboxTargetUrl}
              onChange={(e) => handleCustomTilePermissionChange(e.target.checked)}
              className="rounded border-white/25 bg-black/40 text-claude-accent focus:ring-claude-accent disabled:opacity-40"
            />
            <span>
              Allow this custom feed URL to load online street tiles (unchecked enforces Offline Grid with zero third-party tile calls)
            </span>
          </label>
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

      {/* Live Interactive Transit Fleet Map */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="inline-flex items-center gap-2 font-semibold text-white">
            <MapPin size={14} className="text-claude-accent" />
            <span>
              Live Fleet Map
              {indexedVehicles.length > 0
                ? ` (${indexedVehicles.length.toLocaleString()} plotted)`
                : loading
                  ? " (Decoding protobuf...)"
                  : ""}
            </span>
          </div>
          <span className="text-[11px] font-mono text-claude-text-muted">
            Click any vehicle marker or row below to inspect telemetry
          </span>
        </div>

        {isCustomFeedDisplayed && effectiveBasemapId === "offline" && indexedVehicles.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-100">
            <div className="inline-flex items-center gap-2">
              <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
              <span>
                Custom feed plotted on Offline Grid (0 third-party tile requests). Ready to view on real streets?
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

        <TransitMapViewport
          vehicles={indexedVehicles}
          feedKey={feedKey}
          defaultCenter={defaultCenter}
          ownershipEpoch={ownershipEpoch}
          basemapId={effectiveBasemapId}
          onBasemapChange={handleBasemapChange}
          selectedVehicleKey={selectedVehicleKey}
          onSelectVehicle={setSelectedVehicleKey}
          emptyNotice={
            loading
              ? "Decoding GTFS-Realtime protobuf stream in Rust WASM..."
              : "This feed contains trip schedule updates without GPS coordinates. Switch to MBTA Vehicle Positions or NYC MTA A/C/E to plot live fleet markers."
          }
        />
      </section>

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
                  {displayedVehicles.map((v) => {
                    const isSelected = selectedVehicleKey === v.selectionKey;
                    return (
                      <button
                        key={v.selectionKey}
                        type="button"
                        onClick={() => setSelectedVehicleKey(v.selectionKey)}
                        className={`w-full text-left py-2 px-2 rounded-lg flex items-center justify-between gap-3 transition-colors ${
                          isSelected ? "bg-claude-accent/20" : "hover:bg-white/[0.04]"
                        }`}
                      >
                        <div className="min-w-0 flex items-center gap-2.5">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: routeAccentColor(v.route_id) }}
                          />
                          <div className="min-w-0">
                            <div className="text-white font-semibold truncate">
                              Route {v.route_id ?? "N/A"} &middot;{" "}
                              {v.label ?? v.vehicle_id ?? (v.entity_id || v.selectionKey)}
                            </div>
                            <div className="text-[11px] text-claude-text-muted">
                              {v.latitude.toFixed(4)}, {v.longitude.toFixed(4)}
                            </div>
                          </div>
                        </div>
                        <div className="text-right text-[11px] text-cyan-300 shrink-0">
                          {v.speed_mps != null ? `${(v.speed_mps * 3.6).toFixed(1)} km/h` : "N/A"}
                        </div>
                      </button>
                    );
                  })}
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
                  {displayedUpdates.map((tu, idx) => {
                    const delay = tu.arrival_delay_secs;
                    return (
                      <div
                        key={`${tu.entity_id || "tu"}-${idx}`}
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
