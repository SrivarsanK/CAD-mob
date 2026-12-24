import type { Metadata } from "next";
import { Inter, Outfit } from "next/font/google";
import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";
import ClaudeNavbar from "@/components/layout/v2/ClaudeNavbar";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const outfit = Outfit({
  variable: "--font-outfit",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "CAD-Mob | Local-First Rust WASM Urban Mobility Studio",
  description:
    "Client-side urban trajectory analytics, H3 origin-destination matrices, corridor flows, GTFS-RT decoding, and deterministic zone-closure detour impact powered by Rust WebAssembly.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body
        className={`${inter.variable} ${outfit.variable} antialiased selection:bg-purple-500/30 selection:text-white bg-[#0a0b0f] text-white`}
      >
        <div className="mesh-gradient-bg" />
        <ClaudeNavbar />
        <div className="relative w-full min-h-screen">{children}</div>
      </body>
    </html>
  );
}
