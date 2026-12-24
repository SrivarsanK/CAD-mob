"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "framer-motion";
import { Cpu, Database, Map as MapIcon, Radio, ArrowUpRight } from "lucide-react";

const NAV_LINKS = [
  { href: "/studio", label: "Studio", icon: MapIcon },
  { href: "/data", label: "Datasets", icon: Database },
  { href: "/transit", label: "GTFS-RT", icon: Radio },
] as const;

export default function ClaudeNavbar() {
  const pathname = usePathname();

  return (
    <nav className="fixed top-0 left-0 w-full z-50 px-2.5 sm:px-6 py-3">
      <div className="max-w-[1600px] mx-auto flex items-center justify-between gap-2 claude-glass rounded-2xl px-3 sm:px-6 py-2 sm:py-2.5 border border-white/10">
        <Link href="/" className="flex items-center gap-2 sm:gap-3 group shrink-0">
          <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl claude-accent-gradient flex items-center justify-center shadow-lg shadow-claude-accent/25 transition-transform group-hover:scale-105 duration-300">
            <Cpu size={16} className="text-white" />
          </div>
          <div className="flex flex-col">
            <span className="text-sm sm:text-base font-bold tracking-tight text-white leading-tight">
              CAD-Mob
            </span>
            <span className="hidden sm:block text-[10px] font-mono uppercase tracking-widest text-claude-text-muted leading-none">
              Rust WASM Studio
            </span>
          </div>
        </Link>

        <div className="flex items-center gap-0.5 sm:gap-1 min-w-0">
          {NAV_LINKS.map((link) => {
            const Icon = link.icon;
            const isActive = pathname === link.href;
            return (
              <Link
                key={link.href}
                href={link.href}
                className={`relative px-2 sm:px-4 py-1.5 sm:py-2 text-[11px] sm:text-sm font-medium transition-colors rounded-lg whitespace-nowrap ${
                  isActive
                    ? "text-white"
                    : "text-claude-text-secondary hover:text-white hover:bg-white/5"
                }`}
              >
                <span className="relative z-10 flex items-center gap-1 sm:gap-2">
                  <Icon size={14} className="hidden xs:inline sm:inline" strokeWidth={isActive ? 2.4 : 1.8} />
                  {link.label}
                </span>
                {isActive && (
                  <motion.div
                    layoutId="nav-active"
                    className="absolute inset-0 bg-white/10 rounded-lg border border-white/15"
                    transition={{ type: "spring", stiffness: 380, damping: 32 }}
                  />
                )}
              </Link>
            );
          })}
        </div>

        <div className="hidden md:flex items-center gap-3 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-[10px] font-mono uppercase tracking-wider text-emerald-300">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            Local-First WASM
          </span>
          <Link
            href="https://github.com/SrivarsanK/CAD-mob"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-white transition-colors"
          >
            GitHub
            <ArrowUpRight size={13} />
          </Link>
        </div>
      </div>
    </nav>
  );
}
