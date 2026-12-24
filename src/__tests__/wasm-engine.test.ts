import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyzeTrajectoriesWasm,
  decodeGtfsRtWasm,
  getEngineInfo,
  simulateZoneClosureWasm,
} from "@/lib/wasm/client";
import { BUNDLED_SAMPLES } from "@/lib/datasets/catalog";

const wasmBytes = new Uint8Array(
  readFileSync(resolve(process.cwd(), "public/wasm/cad_mob_wasm.wasm")),
);

describe("cad-mob-core WASM engine (end-to-end binary execution)", () => {
  it("reports engine version and safe-core metadata", async () => {
    const info = await getEngineInfo(wasmBytes);
    expect(info.name).toBe("cad-mob-core");
    expect(info.core_unsafe_code).toBe("forbidden");
    expect(info.target).toBe("wasm32-unknown-unknown");
  });

  it("parses and analyzes all 4 bundled open-format sample datasets cleanly", async () => {
    for (const sample of BUNDLED_SAMPLES) {
      const filePath = resolve(process.cwd(), "public", sample.path.replace(/^\//, ""));
      const content = readFileSync(filePath, "utf8");
      const { data: report, elapsedMs } = await analyzeTrajectoriesWasm(content, {
        format: "auto",
        config: { h3_resolution: sample.defaultH3Res },
        wasmBytes,
      });

      expect(report.detected_format).toBe(sample.format);
      expect(report.cleaning.valid_trips).toBeGreaterThan(0);
      expect(report.cleaning.valid_points).toBeGreaterThan(10);
      expect(report.total_distance_km).toBeGreaterThan(1);
      expect(report.unique_cells).toBeGreaterThan(2);
      expect(report.od_matrix.length).toBeGreaterThan(0);
      expect(report.corridors.length).toBeGreaterThan(0);
      expect(report.hotspots.length).toBeGreaterThan(0);
      expect(report.hotspots[0].boundary.length).toBeGreaterThanOrEqual(7);
      expect(elapsedMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("computes deterministic zone-closure detour impact on bundled Porto sample", async () => {
    const porto = BUNDLED_SAMPLES[0];
    const content = readFileSync(
      resolve(process.cwd(), "public", porto.path.replace(/^\//, "")),
      "utf8",
    );
    const { data: impact } = await simulateZoneClosureWasm(content, porto.presetClosure, {
      format: "porto_csv",
      config: { h3_resolution: 8 },
      wasmBytes,
    });

    expect(impact.total_trips).toBe(64);
    expect(impact.affected_trips).toBeGreaterThan(0);
    expect(impact.affected_trips + impact.unaffected_trips).toBe(impact.total_trips);
    expect(impact.detour_delta_km).toBeGreaterThan(0);
    expect(impact.detour_distance_km).toBeGreaterThan(impact.baseline_affected_distance_km);
    expect(impact.blocked_cells.length).toBeGreaterThan(0);
    expect(impact.impacted_od_pairs.length).toBeGreaterThan(0);
    expect(impact.corridor_redistribution.length).toBeGreaterThan(0);
    expect(impact.detoured_trips.length).toBeGreaterThan(0);
  });

  it("parses GTFS stop_times.txt including post-midnight service hours", async () => {
    const gtfsStopTimes = [
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_lat,stop_lon",
      "NIGHT_1,24:05:00,24:05:30,S1,1,40.7505,-73.9935",
      "NIGHT_1,24:12:00,24:12:30,S2,2,40.7540,-73.9840",
      "NIGHT_1,24:20:00,24:20:30,S3,3,40.7527,-73.9772",
    ].join("\n");

    const { data: report } = await analyzeTrajectoriesWasm(gtfsStopTimes, {
      format: "auto",
      wasmBytes,
    });

    expect(report.detected_format).toBe("gtfs_stop_times");
    expect(report.cleaning.valid_trips).toBe(1);
    expect(report.duration_secs_stats.median).toBe(900);
    expect(report.speed_kmh_stats.count).toBeGreaterThan(0);
  });

  it("supports custom polygon closure and rejects malformed payloads without crashing", async () => {
    const manhattan = BUNDLED_SAMPLES.find((s) => s.id === "manhattan")!;
    const content = readFileSync(
      resolve(process.cwd(), "public", manhattan.path.replace(/^\//, "")),
      "utf8",
    );
    const polygon = {
      kind: "polygon" as const,
      ring: [
        [-73.992, 40.748],
        [-73.978, 40.748],
        [-73.982, 40.759],
        [-73.993, 40.756],
      ] as [number, number][],
    };

    const { data: impact } = await simulateZoneClosureWasm(content, polygon, {
      format: "geo_json",
      wasmBytes,
    });
    expect(impact.affected_trips).toBeGreaterThan(0);
    expect(impact.zone_polygon.length).toBe(5);

    await expect(
      analyzeTrajectoriesWasm("not a supported dataset", { format: "auto", wasmBytes }),
    ).rejects.toThrow(/unable to detect supported format/i);
  });

  it("decodes binary GTFS-Realtime protobuf frames cleanly in Rust WASM", async () => {
    // Minimal FeedMessage with Header (version="2.0") and one VehiclePosition entity
    const encodeVarint = (v: number): number[] => {
      const out: number[] = [];
      let n = v >>> 0;
      do {
        let b = n & 0x7f;
        n >>>= 7;
        if (n !== 0) b |= 0x80;
        out.push(b);
      } while (n !== 0);
      return out;
    };
    const fieldBytes = (num: number, bytes: number[]): number[] => [
      ...encodeVarint((num << 3) | 2),
      ...encodeVarint(bytes.length),
      ...bytes,
    ];
    const f32Bytes = (val: number): number[] => {
      const buf = new ArrayBuffer(4);
      new DataView(buf).setFloat32(0, val, true);
      return Array.from(new Uint8Array(buf));
    };

    const header = fieldBytes(1, Array.from(new TextEncoder().encode("2.0")));
    const pos = [
      ...encodeVarint((1 << 3) | 5),
      ...f32Bytes(42.3554),
      ...encodeVarint((2 << 3) | 5),
      ...f32Bytes(-71.0605),
    ];
    const trip = fieldBytes(5, Array.from(new TextEncoder().encode("Red")));
    const vp = [...fieldBytes(1, trip), ...fieldBytes(2, pos)];
    const entity = [...fieldBytes(1, Array.from(new TextEncoder().encode("e1"))), ...fieldBytes(4, vp)];
    const feedMsg = new Uint8Array([...fieldBytes(1, header), ...fieldBytes(2, entity)]);

    const { data: decoded } = await decodeGtfsRtWasm(feedMsg, wasmBytes);
    expect(decoded.version).toBe("2.0");
    expect(decoded.vehicles).toHaveLength(1);
    expect(decoded.vehicles[0].route_id).toBe("Red");
    expect(decoded.vehicles[0].latitude).toBeCloseTo(42.3554, 3);
    expect(decoded.vehicles[0].longitude).toBeCloseTo(-71.0605, 3);
  });
});
