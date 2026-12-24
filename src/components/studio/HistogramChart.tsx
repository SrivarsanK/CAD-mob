"use client";

import type { DistributionStats } from "@/lib/wasm/types";

interface HistogramChartProps {
  title: string;
  unit: string;
  stats: DistributionStats;
  accentClass?: string;
}

export default function HistogramChart({
  title,
  unit,
  stats,
  accentClass = "bg-claude-accent",
}: HistogramChartProps) {
  if (stats.count === 0 || stats.histogram.length === 0) {
    return (
      <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4">
        <div className="flex items-center justify-between mb-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-claude-text-secondary">
            {title}
          </h4>
          <span className="text-[11px] font-mono text-claude-text-muted">No timestamped data</span>
        </div>
        <p className="text-xs text-claude-text-muted">
          Dataset has geometry only (no per-point timestamps for this metric).
        </p>
      </div>
    );
  }

  const maxCount = Math.max(...stats.histogram.map((b) => b.count), 1);

  return (
    <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-white">{title}</h4>
        <span className="text-[11px] font-mono text-claude-text-muted">
          n={stats.count.toLocaleString()}
        </span>
      </div>

      <div className="grid grid-cols-4 gap-2 text-center">
        <StatPill label="Median" value={`${stats.median.toFixed(1)} ${unit}`} />
        <StatPill label="Mean" value={`${stats.mean.toFixed(1)} ${unit}`} />
        <StatPill label="P90" value={`${stats.p90.toFixed(1)} ${unit}`} />
        <StatPill label="Max" value={`${stats.max.toFixed(1)} ${unit}`} />
      </div>

      <div className="h-24 flex items-end gap-1 pt-2">
        {stats.histogram.map((bin, idx) => {
          const pct = Math.max((bin.count / maxCount) * 100, bin.count > 0 ? 6 : 2);
          return (
            <div
              key={`${bin.min}-${bin.max}-${idx}`}
              className="flex-1 h-full flex flex-col justify-end group relative"
              title={`${bin.min.toFixed(1)}–${bin.max.toFixed(1)} ${unit}: ${bin.count}`}
            >
              <div
                className={`w-full rounded-t-sm transition-all ${accentClass} ${
                  bin.count > 0 ? "opacity-80 group-hover:opacity-100" : "opacity-15"
                }`}
                style={{ height: `${pct}%` }}
              />
            </div>
          );
        })}
      </div>

      <div className="flex justify-between text-[10px] font-mono text-claude-text-muted">
        <span>
          {stats.min.toFixed(1)} {unit}
        </span>
        <span>
          {stats.max.toFixed(1)} {unit}
        </span>
      </div>
    </div>
  );
}

function StatPill({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-black/30 border border-white/5 px-2 py-1.5">
      <div className="text-[9px] font-mono uppercase tracking-wider text-claude-text-muted">
        {label}
      </div>
      <div className="text-xs font-mono font-semibold text-white truncate">{value}</div>
    </div>
  );
}
