use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DatasetFormat {
    #[default]
    Auto,
    GeoJson,
    PortoCsv,
    TDriveCsv,
    GtfsShapes,
    GtfsStopTimes,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct TrajectoryPoint {
    pub lat: f64,
    pub lon: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp_secs: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Trajectory {
    pub id: String,
    pub source_format: DatasetFormat,
    pub points: Vec<TrajectoryPoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AnalysisConfig {
    pub max_speed_kmh: f64,
    pub min_points_per_trip: usize,
    pub stay_radius_meters: f64,
    pub stay_min_duration_secs: i64,
    pub h3_resolution: u8,
    pub top_k_od: usize,
    pub top_k_corridors: usize,
    pub top_k_hotspots: usize,
    pub max_rendered_trips: usize,
}

impl Default for AnalysisConfig {
    fn default() -> Self {
        Self {
            max_speed_kmh: 180.0,
            min_points_per_trip: 2,
            stay_radius_meters: 150.0,
            stay_min_duration_secs: 120,
            h3_resolution: 8,
            top_k_od: 25,
            top_k_corridors: 30,
            top_k_hotspots: 40,
            max_rendered_trips: 500,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CleaningStats {
    pub raw_trips: usize,
    pub valid_trips: usize,
    pub dropped_trips: usize,
    pub raw_points: usize,
    pub valid_points: usize,
    pub dropped_invalid_coords: usize,
    pub dropped_duplicate_timestamps: usize,
    pub dropped_speed_outliers: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BoundingBox {
    pub min_lon: f64,
    pub min_lat: f64,
    pub max_lon: f64,
    pub max_lat: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistogramBin {
    pub min: f64,
    pub max: f64,
    pub count: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DistributionStats {
    pub count: usize,
    pub min: f64,
    pub mean: f64,
    pub median: f64,
    pub p90: f64,
    pub p95: f64,
    pub max: f64,
    pub histogram: Vec<HistogramBin>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OdPair {
    pub origin_cell: String,
    pub destination_cell: String,
    pub origin_center: [f64; 2],
    pub destination_center: [f64; 2],
    pub trip_count: usize,
    pub share_pct: f64,
    pub mean_distance_km: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mean_duration_secs: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CorridorFlow {
    pub from_cell: String,
    pub to_cell: String,
    pub from_center: [f64; 2],
    pub to_center: [f64; 2],
    pub traversals: usize,
    pub unique_trips: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mean_speed_kmh: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HotspotCell {
    pub cell_id: String,
    pub center: [f64; 2],
    pub boundary: Vec<[f64; 2]>,
    pub point_count: usize,
    pub trip_count: usize,
    pub stay_count: usize,
    pub mean_dwell_secs: f64,
    pub density_score: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StayPoint {
    pub trip_id: String,
    pub lat: f64,
    pub lon: f64,
    pub cell_id: String,
    pub duration_secs: i64,
    pub point_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderedTrip {
    pub id: String,
    pub coordinates: Vec<[f64; 2]>,
    pub distance_km: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mean_speed_kmh: Option<f64>,
    pub origin_cell: String,
    pub destination_cell: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnalysisReport {
    pub detected_format: DatasetFormat,
    pub h3_resolution: u8,
    pub cleaning: CleaningStats,
    pub bounds: BoundingBox,
    pub total_distance_km: f64,
    pub unique_cells: usize,
    pub distance_km_stats: DistributionStats,
    pub duration_secs_stats: DistributionStats,
    pub speed_kmh_stats: DistributionStats,
    pub od_matrix: Vec<OdPair>,
    pub corridors: Vec<CorridorFlow>,
    pub hotspots: Vec<HotspotCell>,
    pub stay_points: Vec<StayPoint>,
    pub trips: Vec<RenderedTrip>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ClosureZone {
    Bbox {
        min_lon: f64,
        min_lat: f64,
        max_lon: f64,
        max_lat: f64,
    },
    Polygon {
        ring: Vec<[f64; 2]>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImpactedOdPair {
    pub origin_cell: String,
    pub destination_cell: String,
    pub origin_center: [f64; 2],
    pub destination_center: [f64; 2],
    pub total_trips: usize,
    pub affected_trips: usize,
    pub affected_share_pct: f64,
    pub mean_detour_delta_km: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CorridorRedistribution {
    pub from_cell: String,
    pub to_cell: String,
    pub from_center: [f64; 2],
    pub to_center: [f64; 2],
    pub baseline_traversals: usize,
    pub post_closure_traversals: usize,
    pub delta: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DetouredTrip {
    pub id: String,
    pub baseline_distance_km: f64,
    pub detour_distance_km: f64,
    pub detour_delta_km: f64,
    pub original_coordinates: Vec<[f64; 2]>,
    pub detoured_coordinates: Vec<[f64; 2]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClosureImpactReport {
    pub detected_format: DatasetFormat,
    pub closure_zone: ClosureZone,
    pub zone_polygon: Vec<[f64; 2]>,
    pub blocked_cells: Vec<String>,
    pub total_trips: usize,
    pub affected_trips: usize,
    pub unaffected_trips: usize,
    pub affected_share_pct: f64,
    pub affected_trip_ids: Vec<String>,
    pub baseline_affected_distance_km: f64,
    pub detour_distance_km: f64,
    pub detour_delta_km: f64,
    pub detour_overhead_pct: f64,
    pub impacted_od_pairs: Vec<ImpactedOdPair>,
    pub corridor_redistribution: Vec<CorridorRedistribution>,
    pub detoured_trips: Vec<DetouredTrip>,
}
