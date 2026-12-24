export type DatasetFormat =
  | "auto"
  | "geo_json"
  | "porto_csv"
  | "t_drive_csv"
  | "gtfs_shapes"
  | "gtfs_stop_times";

export interface AnalysisConfig {
  max_speed_kmh: number;
  min_points_per_trip: number;
  stay_radius_meters: number;
  stay_min_duration_secs: number;
  h3_resolution: number;
  top_k_od: number;
  top_k_corridors: number;
  top_k_hotspots: number;
  max_rendered_trips: number;
}

export const DEFAULT_ANALYSIS_CONFIG: AnalysisConfig = {
  max_speed_kmh: 180,
  min_points_per_trip: 2,
  stay_radius_meters: 150,
  stay_min_duration_secs: 120,
  h3_resolution: 8,
  top_k_od: 25,
  top_k_corridors: 30,
  top_k_hotspots: 40,
  max_rendered_trips: 500,
};

export interface CleaningStats {
  raw_trips: number;
  valid_trips: number;
  dropped_trips: number;
  raw_points: number;
  valid_points: number;
  dropped_invalid_coords: number;
  dropped_duplicate_timestamps: number;
  dropped_speed_outliers: number;
}

export interface BoundingBox {
  min_lon: number;
  min_lat: number;
  max_lon: number;
  max_lat: number;
}

export interface HistogramBin {
  min: number;
  max: number;
  count: number;
}

export interface DistributionStats {
  count: number;
  min: number;
  mean: number;
  median: number;
  p90: number;
  p95: number;
  max: number;
  histogram: HistogramBin[];
}

export interface OdPair {
  origin_cell: string;
  destination_cell: string;
  origin_center: [number, number];
  destination_center: [number, number];
  trip_count: number;
  share_pct: number;
  mean_distance_km: number;
  mean_duration_secs?: number;
}

export interface CorridorFlow {
  from_cell: string;
  to_cell: string;
  from_center: [number, number];
  to_center: [number, number];
  traversals: number;
  unique_trips: number;
  mean_speed_kmh?: number;
}

export interface HotspotCell {
  cell_id: string;
  center: [number, number];
  boundary: [number, number][];
  point_count: number;
  trip_count: number;
  stay_count: number;
  mean_dwell_secs: number;
  density_score: number;
}

export interface StayPoint {
  trip_id: string;
  lat: number;
  lon: number;
  cell_id: string;
  duration_secs: number;
  point_count: number;
}

export interface RenderedTrip {
  id: string;
  coordinates: [number, number][];
  distance_km: number;
  duration_secs?: number;
  mean_speed_kmh?: number;
  origin_cell: string;
  destination_cell: string;
}

export interface AnalysisReport {
  detected_format: DatasetFormat;
  h3_resolution: number;
  cleaning: CleaningStats;
  bounds: BoundingBox;
  total_distance_km: number;
  unique_cells: number;
  distance_km_stats: DistributionStats;
  duration_secs_stats: DistributionStats;
  speed_kmh_stats: DistributionStats;
  od_matrix: OdPair[];
  corridors: CorridorFlow[];
  hotspots: HotspotCell[];
  stay_points: StayPoint[];
  trips: RenderedTrip[];
}

export type ClosureZone =
  | {
      kind: "bbox";
      min_lon: number;
      min_lat: number;
      max_lon: number;
      max_lat: number;
    }
  | {
      kind: "polygon";
      ring: [number, number][];
    };

export interface ImpactedOdPair {
  origin_cell: string;
  destination_cell: string;
  origin_center: [number, number];
  destination_center: [number, number];
  total_trips: number;
  affected_trips: number;
  affected_share_pct: number;
  mean_detour_delta_km: number;
}

export interface CorridorRedistribution {
  from_cell: string;
  to_cell: string;
  from_center: [number, number];
  to_center: [number, number];
  baseline_traversals: number;
  post_closure_traversals: number;
  delta: number;
}

export interface DetouredTrip {
  id: string;
  baseline_distance_km: number;
  detour_distance_km: number;
  detour_delta_km: number;
  original_coordinates: [number, number][];
  detoured_coordinates: [number, number][];
}

export interface ClosureImpactReport {
  detected_format: DatasetFormat;
  closure_zone: ClosureZone;
  zone_polygon: [number, number][];
  blocked_cells: string[];
  total_trips: number;
  affected_trips: number;
  unaffected_trips: number;
  affected_share_pct: number;
  affected_trip_ids: string[];
  baseline_affected_distance_km: number;
  detour_distance_km: number;
  detour_delta_km: number;
  detour_overhead_pct: number;
  impacted_od_pairs: ImpactedOdPair[];
  corridor_redistribution: CorridorRedistribution[];
  detoured_trips: DetouredTrip[];
}

export interface EngineInfo {
  name: string;
  version: string;
  core_unsafe_code: string;
  target: string;
}

export interface TimedResult<T> {
  data: T;
  elapsedMs: number;
}

export interface GtfsRtVehicle {
  entity_id: string;
  vehicle_id?: string | null;
  label?: string | null;
  trip_id?: string | null;
  route_id?: string | null;
  latitude: number;
  longitude: number;
  bearing?: number | null;
  speed_mps?: number | null;
  timestamp?: number | null;
}

export interface GtfsRtTripUpdate {
  entity_id: string;
  trip_id?: string | null;
  route_id?: string | null;
  stop_id?: string | null;
  arrival_delay_secs?: number | null;
  arrival_time?: number | null;
}

export interface GtfsRtFeed {
  version?: string | null;
  timestamp?: number | null;
  vehicles: GtfsRtVehicle[];
  trip_updates: GtfsRtTripUpdate[];
}
