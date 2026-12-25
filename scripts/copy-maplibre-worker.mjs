import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const source = resolve("node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs");
const destination = resolve("public/maplibre/maplibre-gl-worker.mjs");

if (!existsSync(source)) {
  console.warn(`MapLibre worker source not found at ${source}; skipping copy.`);
  process.exit(0);
}

mkdirSync(dirname(destination), { recursive: true });
copyFileSync(source, destination);
console.log(`Copied ${source} -> ${destination}`);
