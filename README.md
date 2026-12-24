# CAD-Mob

**Local-First, Rust/WebAssembly Open Urban Mobility & Trajectory Analytics Studio.**

CAD-Mob is a privacy-first, `$0/mo` browser workbench for urban mobility researchers, transit engineers, and civic-tech analysts. Drop raw GPS trajectory files directly into your browser and compute cleaned Haversine kinematics, H3 spatial hexagon aggregation, origin-destination (OD) matrices, corridor flow volumes, dwell stay-points, and deterministic zone-closure detour impact in pure Rust compiled to `wasm32-unknown-unknown`.

All trajectory parsing and spatial analytics run locally inside your browser tab with **zero backend uploads** and **zero fabricated ML outputs**.

---

## v1.0 Architecture Pivot (Transparency Note)

Earlier prototype commits on this repository included speculative Python/Express service stubs (`prodiff.py`, `causal.py`, `agentmove.py`), missing parser imports, and static placeholder dashboard counters. In **v1.0**, every stubbed ML module, broken backend container, and hardcoded vanity metric was deleted and replaced with a verified, deterministic Rust analytics core:

```text
+-------------------------------------------------------------------------+
| Next.js 16 + React 19 + MapLibre GL Studio UI (Static / Vercel, $0/mo)  |
|  - /         Overview & honest architecture documentation               |
|  - /studio   Interactive MapLibre GL map (Carto Dark Matter / OSM),     |
|              H3 hex hotspots, corridors, stays, zone-closure drawing,   |
|              and GeoJSON / OD CSV / JSON report exports                 |
|  - /data     Local dataset format sandbox & cleaning audit diagnostics  |
|  - /transit  SSRF-guarded public GTFS-RT protobuf feed inspector        |
+-------------------------------+-----------------------------------------+
                                | Single batched JSON/binary buffer call
                                v
+-------------------------------------------------------------------------+
| crates/cad-mob-wasm -> public/wasm/cad_mob_wasm.wasm (wasm32, 0 imports)|
|   wraps crates/cad-mob-core (#![forbid(unsafe_code)])                   |
|   - Parsers: GeoJSON, Porto Taxi CSV, Beijing T-Drive, GTFS shapes/stops|
|   - Cleaner: WGS-84 range, monotonic timestamps, Haversine speed filter |
|   - Spatial: pure-Rust h3o (Res 5-10) OD matrix, corridors, hotspots    |
|   - Stays:   sliding-window dwell clustering (radius + min duration)    |
|   - Closure: exact segment-polygon intersection + geometric perimeter   |
|              detour routing + corridor traversal redistribution         |
|   - GTFS-RT: safe zero-dependency protobuf wire decoder (no protobufjs) |
+-------------------------------------------------------------------------+
```

---

## Supported Formats

| Format | Schema & Auto-Detection |
|---|---|
| **GeoJSON** | `FeatureCollection`, `Feature`, `LineString`, or `MultiLineString` with optional `properties.timestamps` or `start_time` + `interval_secs` |
| **Porto Taxi CSV** | ECML/PKDD schema (`TRIP_ID`, `TIMESTAMP`, `MISSING_DATA`, `POLYLINE` JSON `[[lon,lat],...]`, 15-second GPS epoch) |
| **T-Drive CSV / TXT** | Microsoft Research schema (`taxi_id,timestamp,lon,lat`, with or without headers; auto-splits trips across >30 min gaps) |
| **GTFS `shapes.txt`** | Standard `shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence` ordered numerically |
| **GTFS `stop_times.txt`** | Joined `trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_lat,stop_lon` supporting post-midnight service hours (`>= 24:00:00`) |
| **GTFS-Realtime `.pb`** | Binary `FeedMessage` vehicle positions and trip updates decoded inside Rust WASM via `/api/transit` |

Bundled compact open-format benchmark samples live under `public/samples/` (`porto-taxi-sample.csv`, `tdrive-beijing-sample.txt`, `manhattan-corridors.geojson`, `boston-gtfs-shapes.txt`) so every view works out of the box with zero API keys or databases.

---

## Local Development

### Prerequisites

- **Rust 1.97+** with `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`)
- **Node.js 22+** and `npm`

### Build & Run

```bash
# 1. Verify Rust core & compile WebAssembly binary
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
npm run wasm:build

# 2. Install web dependencies & verify frontend
npm ci
npm run typecheck
npm run lint
npm test
npm run build

# 3. Start local server
npm run dev
```

Visit `http://localhost:3000/studio` to load bundled samples or drag-and-drop your own trajectory files.

---

## Security & Hosting ($0/mo)

- **Zero backend trajectory storage:** User files never leave the browser.
- **Memory safety:** `crates/cad-mob-core` enforces `#![forbid(unsafe_code)]`; `crates/cad-mob-wasm` isolates FFI linear-memory helpers with `#![deny(unsafe_op_in_unsafe_fn)]` and zero WASM host imports.
- **SSRF protection on `/api/transit`:** Custom feed URLs require `https://`, disable redirects (`redirect: "error"`), enforce a 5 MiB size limit and 8s timeout, and block loopback, RFC1918, link-local (`169.254.169.254`), IPv6 private, numeric IP encodings, and embedded credentials.
- **Keyless basemaps:** MapLibre GL uses CartoDB Dark Matter / OpenStreetMap raster tiles (no Mapbox token required).
- **Zero-cost deployment:** Ready for Vercel (`vercel.json` included) with zero database or GPU costs.

---

## License

MIT
