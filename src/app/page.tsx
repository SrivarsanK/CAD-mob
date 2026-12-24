import Link from "next/link";
import {
  ArrowRight,
  Cpu,
  Database,
  FileCode2,
  Hexagon,
  Lock,
  Radio,
  Route,
  ShieldCheck,
} from "lucide-react";
import { BUNDLED_SAMPLES } from "@/lib/datasets/catalog";

const CAPABILITIES = [
  {
    icon: FileCode2,
    title: "Multi-Format Rust Parsers",
    description:
      "Auto-detects and parses GeoJSON LineStrings, ECML/PKDD Porto Taxi CSV polylines, Microsoft T-Drive traces, and GTFS shapes.txt / stop_times.txt in one batched WASM call.",
  },
  {
    icon: Hexagon,
    title: "H3 Spatial Grid & OD Matrices",
    description:
      "Bins trips into pure-Rust h3o hexagonal cells (Res 7-9), aggregates origin-destination matrices, corridor traversals, Haversine speeds, and dwell stay-points.",
  },
  {
    icon: Route,
    title: "Deterministic Zone-Closure Engine",
    description:
      "Draw any bounding box or polygon closure on MapLibre GL to compute exact affected trips, impacted OD pairs, geometric perimeter detours, and corridor load redistribution.",
  },
  {
    icon: Lock,
    title: "100% Local-First Privacy ($0/mo)",
    description:
      "Your GPS trajectories stay inside your browser tab. The cad-mob-core crate (#![forbid(unsafe_code)]) runs locally via WebAssembly with zero backend upload.",
  },
] as const;

export default function HomePage() {
  return (
    <main className="v2-root min-h-screen pt-28 pb-20 px-4 sm:px-6 max-w-6xl mx-auto space-y-20">
      {/* Hero */}
      <section className="text-center space-y-6 max-w-4xl mx-auto">
        <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-claude-accent/15 border border-claude-accent/30 text-violet-200 text-xs font-mono uppercase tracking-wider">
          <Cpu size={13} />
          v1.0 Honest Pivot &middot; Rust 1.97 + WebAssembly
        </div>

        <h1 className="text-4xl sm:text-6xl font-bold tracking-tight claude-gradient-text leading-[1.08]">
          Local-First Urban Mobility &amp; Trajectory Analytics Studio
        </h1>

        <p className="text-base sm:text-lg text-claude-text-secondary max-w-2xl mx-auto leading-relaxed">
          Drop raw GeoJSON, Porto Taxi CSV, Beijing T-Drive, or GTFS files into your browser and run
          deterministic H3 origin-destination analytics, corridor flow aggregation, and zone-closure
          detour impact directly in Rust WebAssembly. Zero fabricated ML, zero server upload.
        </p>

        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <Link
            href="/studio"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-claude-accent hover:bg-claude-accent/90 text-white font-semibold text-sm shadow-lg shadow-claude-accent/25 transition-all"
          >
            Launch Mobility Studio
            <ArrowRight size={16} />
          </Link>
          <Link
            href="/data"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-white font-semibold text-sm transition-colors"
          >
            <Database size={16} />
            Inspect Format Sandbox
          </Link>
          <Link
            href="/transit"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-white font-semibold text-sm transition-colors"
          >
            <Radio size={16} />
            Live GTFS-RT Viewer
          </Link>
        </div>
      </section>

      {/* Capabilities Grid */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {CAPABILITIES.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.title}
              className="claude-card rounded-2xl p-6 space-y-3 border border-white/10"
            >
              <div className="w-10 h-10 rounded-xl bg-claude-accent/15 border border-claude-accent/25 text-violet-300 flex items-center justify-center">
                <Icon size={20} />
              </div>
              <h2 className="text-lg font-bold text-white">{item.title}</h2>
              <p className="text-sm text-claude-text-secondary leading-relaxed">
                {item.description}
              </p>
            </div>
          );
        })}
      </section>

      {/* Bundled Open-Format Benchmark Samples */}
      <section className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h2 className="text-2xl font-bold text-white">Bundled Open-Format Benchmark Samples</h2>
            <p className="text-sm text-claude-text-secondary">
              Compact reproducible trajectory fixtures included locally so you can test every parser
              and closure scenario immediately without credentials or external databases.
            </p>
          </div>
          <Link
            href="/studio"
            className="text-xs font-mono uppercase tracking-wider text-violet-300 hover:text-white transition-colors"
          >
            Open in Studio &rarr;
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {BUNDLED_SAMPLES.map((sample) => (
            <div
              key={sample.id}
              className="rounded-2xl bg-claude-surface border border-white/10 p-5 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white">{sample.name}</h3>
                <span className="px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-[10px] font-mono text-violet-200">
                  {sample.formatLabel}
                </span>
              </div>
              <p className="text-xs text-claude-text-secondary leading-relaxed">
                {sample.description}
              </p>
              <div className="text-[11px] font-mono text-claude-text-muted pt-1">
                {sample.city} &middot; Default H3 Res {sample.defaultH3Res}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Architectural Integrity Note */}
      <section className="rounded-2xl bg-emerald-500/[0.06] border border-emerald-500/20 p-6 flex flex-col sm:flex-row items-start gap-4">
        <ShieldCheck size={24} className="text-emerald-400 shrink-0 mt-0.5" />
        <div className="space-y-1.5">
          <h2 className="text-sm font-bold text-white uppercase tracking-wider">
            Verifiable Math Only &middot; Zero Fabricated Telemetry
          </h2>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            Every KPI, H3 cell polygon, OD pair, stay-point, and detour delta displayed across
            CAD-Mob is computed live from loaded trajectory coordinates inside{" "}
            <code className="font-mono text-emerald-300">crates/cad-mob-core</code> compiled to{" "}
            <code className="font-mono text-emerald-300">wasm32-unknown-unknown</code>. Legacy
            stubbed ML scripts and hardcoded vanity counters have been removed.
          </p>
        </div>
      </section>
    </main>
  );
}
