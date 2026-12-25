import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const optional = process.argv.includes("--optional");
const source = resolve("node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs");
const destination = resolve("public/maplibre/maplibre-gl-worker.mjs");

if (!existsSync(source)) {
  if (optional) {
    console.warn(`MapLibre worker source not found at ${source}; skipping optional copy.`);
    process.exit(0);
  }
  console.error(
    `Required MapLibre worker missing at ${source}. Run "npm ci" or install "maplibre-gl" before building.`,
  );
  process.exit(1);
}

mkdirSync(dirname(destination), { recursive: true });
copyFileSync(source, destination);
console.log(`Copied ${source} -> ${destination}`);
