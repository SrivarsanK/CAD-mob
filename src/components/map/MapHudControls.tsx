"use client";

import { type KeyboardEvent, type ReactNode, useRef } from "react";
import {
  AlertTriangle,
  Crosshair,
  EyeOff,
  Globe,
  Grid2x2,
  Map as MapIcon,
  Minus,
  Moon,
  Plus,
  RotateCcw,
  Satellite,
  Sun,
} from "lucide-react";
import {
  BASEMAP_DEFINITIONS,
  type BasemapId,
  type BasemapTone,
} from "@/lib/map/basemaps";

const BASEMAP_ICONS: Record<BasemapId, typeof Moon> = {
  dark: Moon,
  streets: MapIcon,
  light: Sun,
  satellite: Satellite,
  offline: Grid2x2,
};

interface BasemapSwitcherProps {
  activeBasemap: BasemapId;
  tone: BasemapTone;
  onSelect: (id: BasemapId) => void;
  className?: string;
}

export function BasemapSwitcher({
  activeBasemap,
  tone,
  onSelect,
  className = "",
}: BasemapSwitcherProps) {
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const shellClass =
    tone === "light"
      ? "bg-white/92 border-slate-900/15 shadow-lg shadow-slate-900/15"
      : "bg-[#0d1018]/88 border-white/15 shadow-lg shadow-black/50";

  const handleKeyDown = (ev: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = BASEMAP_DEFINITIONS.length;
    let nextIndex: number | null = null;
    if (ev.key === "ArrowRight" || ev.key === "ArrowDown") {
      nextIndex = (index + 1) % count;
    } else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") {
      nextIndex = (index - 1 + count) % count;
    } else if (ev.key === "Home") {
      nextIndex = 0;
    } else if (ev.key === "End") {
      nextIndex = count - 1;
    }

    if (nextIndex !== null) {
      ev.preventDefault();
      onSelect(BASEMAP_DEFINITIONS[nextIndex].id);
      buttonRefs.current[nextIndex]?.focus();
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label="Basemap style"
      className={`inline-flex items-center gap-0.5 p-1 rounded-xl backdrop-blur-md border ${shellClass} ${className}`}
    >
      {BASEMAP_DEFINITIONS.map((basemap, idx) => {
        const Icon = BASEMAP_ICONS[basemap.id];
        const active = basemap.id === activeBasemap;
        const inactiveClass =
          tone === "light"
            ? "text-slate-700 hover:text-slate-950 hover:bg-slate-900/8"
            : "text-slate-300 hover:text-white hover:bg-white/10";

        return (
          <button
            key={basemap.id}
            ref={(el) => {
              buttonRefs.current[idx] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            title={
              basemap.privacyLocalOnly
                ? "Offline Coordinate Grid: zero external tile calls for strict location privacy"
                : `${basemap.label} basemap`
            }
            onClick={() => onSelect(basemap.id)}
            onKeyDown={(ev) => handleKeyDown(ev, idx)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude-accent ${
              active
                ? "bg-claude-accent text-white shadow-sm"
                : inactiveClass
            }`}
          >
            <Icon size={12} aria-hidden="true" />
            <span className="hidden sm:inline">{basemap.shortLabel}</span>
          </button>
        );
      })}
    </div>
  );
}

interface MapCameraControlsProps {
  tone: BasemapTone;
  canFitData: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitData: () => void;
  onResetView: () => void;
}

export function MapCameraControls({
  tone,
  canFitData,
  onZoomIn,
  onZoomOut,
  onFitData,
  onResetView,
}: MapCameraControlsProps) {
  const shellClass =
    tone === "light"
      ? "bg-white/92 border-slate-900/15 shadow-lg shadow-slate-900/15 text-slate-800"
      : "bg-[#0d1018]/88 border-white/15 shadow-lg shadow-black/50 text-slate-200";
  const btnHover =
    tone === "light" ? "hover:bg-slate-900/8 hover:text-slate-950" : "hover:bg-white/12 hover:text-white";
  const divider = tone === "light" ? "border-slate-900/10" : "border-white/10";

  return (
    <div
      aria-label="Map camera controls"
      className={`flex flex-col rounded-xl backdrop-blur-md border overflow-hidden ${shellClass}`}
    >
      <button
        type="button"
        onClick={onZoomIn}
        title="Zoom in"
        aria-label="Zoom in"
        className={`w-8 h-8 flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-claude-accent ${btnHover}`}
      >
        <Plus size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onZoomOut}
        title="Zoom out"
        aria-label="Zoom out"
        className={`w-8 h-8 flex items-center justify-center border-t transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-claude-accent ${divider} ${btnHover}`}
      >
        <Minus size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onFitData}
        disabled={!canFitData}
        title="Fit map to loaded data"
        aria-label="Fit map to loaded data"
        className={`w-8 h-8 flex items-center justify-center border-t transition-colors disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-claude-accent ${divider} ${btnHover}`}
      >
        <Crosshair size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onResetView}
        title="Reset orientation and view"
        aria-label="Reset orientation and view"
        className={`w-8 h-8 flex items-center justify-center border-t transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-claude-accent ${divider} ${btnHover}`}
      >
        <RotateCcw size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

interface MapStatusPillProps {
  tone: BasemapTone;
  basemapId: BasemapId;
  providerName: string;
  isFallback: boolean;
  isLoadingStyle: boolean;
}

export function MapStatusPill({
  tone,
  basemapId,
  providerName,
  isFallback,
  isLoadingStyle,
}: MapStatusPillProps) {
  if (!isLoadingStyle && !isFallback && basemapId !== "offline") {
    return null;
  }

  const surfaceClass =
    tone === "light"
      ? "bg-white/92 border-slate-900/15 text-slate-700 shadow-md"
      : "bg-[#0d1018]/88 border-white/15 text-slate-200 shadow-md";

  return (
    <div
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg backdrop-blur-md border text-[10px] font-mono ${surfaceClass}`}
    >
      {basemapId === "offline" ? (
        <>
          <EyeOff size={11} className="text-emerald-400" aria-hidden="true" />
          <span>Offline Grid · 0 external tiles</span>
        </>
      ) : isLoadingStyle ? (
        <>
          <Globe size={11} className="animate-pulse text-claude-accent" aria-hidden="true" />
          <span>Loading {providerName}...</span>
        </>
      ) : (
        <>
          <Globe size={11} className="text-amber-400" aria-hidden="true" />
          <span>Fallback: {providerName}</span>
        </>
      )}
    </div>
  );
}

interface MapLegendShellProps {
  tone: BasemapTone;
  children: ReactNode;
}

export function MapLegendShell({ tone, children }: MapLegendShellProps) {
  const surfaceClass =
    tone === "light"
      ? "bg-white/92 border-slate-900/15 text-slate-800 shadow-md shadow-slate-900/10"
      : "bg-[#0d1018]/85 border-white/12 text-slate-200 shadow-md shadow-black/45";

  return (
    <div
      className={`hidden sm:flex flex-wrap items-center gap-3 px-3 py-1.5 rounded-lg backdrop-blur-md border text-[10px] font-mono ${surfaceClass}`}
    >
      {children}
    </div>
  );
}

export function MapWebGLFallback({
  title,
  detail,
}: {
  title: string;
  detail: string;
}) {
  return (
    <div className="w-full h-full min-h-[480px] rounded-2xl border border-white/10 bg-[#0b0e16] flex flex-col items-center justify-center p-8 text-center gap-3">
      <div className="w-11 h-11 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-300">
        <AlertTriangle size={20} aria-hidden="true" />
      </div>
      <h3 className="text-sm font-semibold text-white">{title}</h3>
      <p className="text-xs text-slate-300 max-w-md leading-relaxed">{detail}</p>
    </div>
  );
}
