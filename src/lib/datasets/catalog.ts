import type { ClosureZone, DatasetFormat } from "@/lib/wasm/types";

export interface BundledSample {
  id: string;
  name: string;
  city: string;
  format: DatasetFormat;
  formatLabel: string;
  path: string;
  description: string;
  attribution: string;
  defaultH3Res: number;
  presetClosureLabel: string;
  presetClosure: ClosureZone;
}

export const BUNDLED_SAMPLES: readonly BundledSample[] = [
  {
    id: "porto",
    name: "Porto Taxi Corridors (Sample)",
    city: "Porto, Portugal",
    format: "porto_csv",
    formatLabel: "Porto CSV Polyline",
    path: "/samples/porto-taxi-sample.csv",
    description:
      "64 multi-segment urban taxi trips formatted in the ECML/PKDD Porto Taxi CSV schema with 15-second GPS intervals and station dwell stops.",
    attribution: "Compact open-format benchmark sample (ECML/PKDD Porto CSV schema)",
    defaultH3Res: 8,
    presetClosureLabel: "Block Aliados / Sao Bento Core",
    presetClosure: {
      kind: "bbox",
      min_lon: -8.616,
      min_lat: 41.1445,
      max_lon: -8.6065,
      max_lat: 41.1525,
    },
  },
  {
    id: "tdrive",
    name: "Beijing T-Drive Traces (Sample)",
    city: "Beijing, China",
    format: "t_drive_csv",
    formatLabel: "T-Drive CSV/TXT",
    path: "/samples/tdrive-beijing-sample.txt",
    description:
      "Headerless taxi_id,timestamp,lon,lat traces for 20 taxis split across 40 trips with 30-minute gap segmentation and central corridor dwells.",
    attribution: "Compact open-format benchmark sample (Microsoft Research T-Drive schema)",
    defaultH3Res: 7,
    presetClosureLabel: "Block Tiananmen / Wangfujing Axis",
    presetClosure: {
      kind: "bbox",
      min_lon: 116.392,
      min_lat: 39.904,
      max_lon: 116.418,
      max_lat: 39.919,
    },
  },
  {
    id: "manhattan",
    name: "Manhattan Multi-Modal Corridors (Sample)",
    city: "New York City, USA",
    format: "geo_json",
    formatLabel: "GeoJSON FeatureCollection",
    path: "/samples/manhattan-corridors.geojson",
    description:
      "42 timestamped e-bike, shuttle, and courier LineString trips across Midtown and Lower Manhattan avenues with dwell stops.",
    attribution: "Compact open-format benchmark sample (RFC 7946 GeoJSON schema)",
    defaultH3Res: 8,
    presetClosureLabel: "Block Midtown / Bryant Park Box",
    presetClosure: {
      kind: "bbox",
      min_lon: -73.9895,
      min_lat: 40.7495,
      max_lon: -73.9795,
      max_lat: 40.7575,
    },
  },
  {
    id: "boston_gtfs",
    name: "Boston Transit Shapes (Sample)",
    city: "Boston, USA",
    format: "gtfs_shapes",
    formatLabel: "GTFS shapes.txt",
    path: "/samples/boston-gtfs-shapes.txt",
    description:
      "8 rapid-transit and high-frequency bus corridor geometries in standard GTFS shapes.txt format converging on Downtown Crossing and Park St.",
    attribution: "Compact open-format benchmark sample (MobilityData GTFS shapes.txt schema)",
    defaultH3Res: 8,
    presetClosureLabel: "Block Park St / Downtown Crossing",
    presetClosure: {
      kind: "bbox",
      min_lon: -71.066,
      min_lat: 42.3525,
      max_lon: -71.056,
      max_lat: 42.3595,
    },
  },
] as const;

export function formatDatasetLabel(format: DatasetFormat): string {
  switch (format) {
    case "geo_json":
      return "GeoJSON";
    case "porto_csv":
      return "Porto CSV";
    case "t_drive_csv":
      return "T-Drive CSV";
    case "gtfs_shapes":
      return "GTFS shapes.txt";
    case "gtfs_stop_times":
      return "GTFS stop_times.txt";
    case "auto":
      return "Auto-Detect";
  }
}
