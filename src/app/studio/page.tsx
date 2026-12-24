import MobilityStudio from "@/components/studio/MobilityStudio";

export const metadata = {
  title: "Studio | CAD-Mob Rust WASM Urban Mobility",
  description:
    "Interactive MapLibre GL trajectory workbench powered client-side by Rust WebAssembly.",
};

export default function StudioPage() {
  return <MobilityStudio />;
}
