import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const source = resolve("target/wasm32-unknown-unknown/release/cad_mob_wasm.wasm");
const destination = resolve("public/wasm/cad_mob_wasm.wasm");

mkdirSync(dirname(destination), { recursive: true });
copyFileSync(source, destination);
console.log(`Copied ${source} -> ${destination}`);
