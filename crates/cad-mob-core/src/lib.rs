#![forbid(unsafe_code)]
#![deny(clippy::all)]

pub mod analytics;
pub mod closure;
pub mod error;
pub mod geo_math;
pub mod gtfs_rt;
pub mod model;
pub mod parsers;

use crate::analytics::{analyze_cleaned, clean_trajectories, validate_config};
use crate::closure::compute_closure_impact;
pub use crate::error::CadMobError;
pub use crate::gtfs_rt::{GtfsRtFeed, GtfsRtTripUpdate, GtfsRtVehicle, decode_gtfs_rt_feed};
pub use crate::model::{
    AnalysisConfig, AnalysisReport, BoundingBox, CleaningStats, ClosureImpactReport, ClosureZone,
    CorridorFlow, CorridorRedistribution, DatasetFormat, DetouredTrip, DistributionStats,
    HistogramBin, HotspotCell, ImpactedOdPair, OdPair, RenderedTrip, StayPoint, Trajectory,
    TrajectoryPoint,
};
pub use crate::parsers::parse_trajectories;

/// Parses, cleans, and runs full urban mobility spatial analytics on a raw dataset payload.
pub fn analyze_dataset(
    input: &str,
    format: DatasetFormat,
    config: &AnalysisConfig,
) -> Result<AnalysisReport, CadMobError> {
    let resolution = validate_config(config)?;
    let (detected_format, raw_trajectories) = parse_trajectories(input, format)?;
    let (cleaned, cleaning_stats) = clean_trajectories(&raw_trajectories, config, resolution)?;
    Ok(analyze_cleaned(
        detected_format,
        &cleaned,
        cleaning_stats,
        config,
    ))
}

/// Runs deterministic zone-closure and detour impact simulation directly on loaded trajectories.
pub fn simulate_zone_closure(
    input: &str,
    format: DatasetFormat,
    config: &AnalysisConfig,
    zone: &ClosureZone,
) -> Result<ClosureImpactReport, CadMobError> {
    let resolution = validate_config(config)?;
    let (detected_format, raw_trajectories) = parse_trajectories(input, format)?;
    let (cleaned, _) = clean_trajectories(&raw_trajectories, config, resolution)?;
    compute_closure_impact(detected_format, &cleaned, zone, resolution)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_PORTO: &str = concat!(
        "TRIP_ID,CALL_TYPE,ORIGIN_CALL,ORIGIN_STAND,TAXI_ID,TIMESTAMP,DAY_TYPE,MISSING_DATA,POLYLINE\n",
        "\"T1\",\"C\",\"\",\"\",\"100\",1372636800,\"A\",False,\"[[-8.6240,41.1500],[-8.6215,41.1500],[-8.6190,41.1500],[-8.6165,41.1500],[-8.6140,41.1500],[-8.6115,41.1500],[-8.6090,41.1500]]\"\n",
        "\"T2\",\"C\",\"\",\"\",\"101\",1372637000,\"A\",False,\"[[-8.6240,41.1640],[-8.6215,41.1640],[-8.6190,41.1640],[-8.6165,41.1640],[-8.6140,41.1640],[-8.6115,41.1640],[-8.6090,41.1640]]\"\n"
    );

    #[test]
    fn analyzes_porto_dataset_end_to_end() {
        let report = analyze_dataset(
            SAMPLE_PORTO,
            DatasetFormat::Auto,
            &AnalysisConfig::default(),
        )
        .expect("analysis should succeed");
        assert_eq!(report.detected_format, DatasetFormat::PortoCsv);
        assert_eq!(report.cleaning.raw_trips, 2);
        assert_eq!(report.cleaning.valid_trips, 2);
        assert_eq!(report.cleaning.dropped_speed_outliers, 0);
        assert!(
            report.total_distance_km > 2.2 && report.total_distance_km < 2.8,
            "got total_distance_km={}",
            report.total_distance_km
        );
        assert_eq!(report.od_matrix.len(), 2);
        assert!(!report.corridors.is_empty());
        assert!(!report.hotspots.is_empty());
        assert!(report.speed_kmh_stats.mean > 40.0 && report.speed_kmh_stats.mean < 60.0);
    }

    #[test]
    fn drops_invalid_coords_and_speed_teleports() {
        let geojson = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "id": "noisy-1", "timestamps": [1000, 1010, 1020, 1030, 1040] },
                "geometry": {
                    "type": "LineString",
                    "coordinates": [
                        [-8.6200, 41.1500],
                        [999.0, 41.1500],
                        [-8.6190, 41.1505],
                        [-7.0000, 42.5000],
                        [-8.6180, 41.1510]
                    ]
                }
            }]
        }"#;
        let report = analyze_dataset(geojson, DatasetFormat::GeoJson, &AnalysisConfig::default())
            .expect("should clean noisy trajectory");
        assert_eq!(report.cleaning.dropped_invalid_coords, 1);
        assert_eq!(report.cleaning.dropped_speed_outliers, 1);
        assert_eq!(report.cleaning.valid_points, 3);
    }

    #[test]
    fn detects_stay_points_for_dwell_clusters() {
        let geojson = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "id": "dwell-trip", "timestamps": [0, 60, 120, 180, 240, 300] },
                "geometry": {
                    "type": "LineString",
                    "coordinates": [
                        [-8.6200, 41.1500],
                        [-8.6201, 41.1501],
                        [-8.6202, 41.1500],
                        [-8.6200, 41.1501],
                        [-8.6100, 41.1550],
                        [-8.6000, 41.1600]
                    ]
                }
            }]
        }"#;
        let report = analyze_dataset(geojson, DatasetFormat::GeoJson, &AnalysisConfig::default())
            .expect("should detect stay point");
        assert_eq!(report.stay_points.len(), 1);
        assert_eq!(report.stay_points[0].duration_secs, 180);
        assert_eq!(report.stay_points[0].point_count, 4);
    }

    #[test]
    fn zone_closure_impacts_only_crossing_trip_with_positive_detour() {
        let zone = ClosureZone::Bbox {
            min_lon: -8.622,
            min_lat: 41.147,
            max_lon: -8.612,
            max_lat: 41.153,
        };
        let impact = simulate_zone_closure(
            SAMPLE_PORTO,
            DatasetFormat::PortoCsv,
            &AnalysisConfig::default(),
            &zone,
        )
        .expect("closure simulation should succeed");

        assert_eq!(impact.total_trips, 2);
        assert_eq!(impact.affected_trips, 1);
        assert_eq!(impact.unaffected_trips, 1);
        assert_eq!(impact.affected_trip_ids, vec!["T1".to_string()]);
        assert!((impact.affected_share_pct - 50.0).abs() < 0.01);
        assert!(
            impact.detour_delta_km > 0.0,
            "detour should add positive distance, got {}",
            impact.detour_delta_km
        );
        assert_eq!(impact.impacted_od_pairs.len(), 1);
        assert!(!impact.corridor_redistribution.is_empty());
    }

    #[test]
    fn polygon_closure_rejects_degenerate_ring() {
        let bad = ClosureZone::Polygon {
            ring: vec![[-8.62, 41.15], [-8.61, 41.15]],
        };
        let err = simulate_zone_closure(
            SAMPLE_PORTO,
            DatasetFormat::PortoCsv,
            &AnalysisConfig::default(),
            &bad,
        )
        .expect_err("degenerate polygon must fail");
        assert!(matches!(err, CadMobError::InvalidClosureZone(_)));
    }

    #[test]
    fn normalizes_numeric_ms_timestamps_and_enforces_order_across_untimed_points() {
        let geojson = r#"{
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": { "id": "ms-numeric", "timestamps": [1700000000000, 1700000060000] },
                    "geometry": { "type": "LineString", "coordinates": [[-8.62, 41.15], [-8.615, 41.15]] }
                },
                {
                    "type": "Feature",
                    "properties": { "id": "untimed-gap", "timestamps": [1000, null, 900, 1060] },
                    "geometry": { "type": "LineString", "coordinates": [[-8.62, 41.15], [-8.619, 41.15], [-8.618, 41.15], [-8.617, 41.15]] }
                }
            ]
        }"#;
        let report = analyze_dataset(geojson, DatasetFormat::GeoJson, &AnalysisConfig::default())
            .expect("should analyze");
        assert_eq!(report.cleaning.dropped_duplicate_timestamps, 1);
        assert_eq!(report.trips.len(), 2);
        assert_eq!(report.trips[0].duration_secs, Some(60.0));
        assert_eq!(report.trips[1].duration_secs, Some(60.0));
    }

    #[test]
    fn rejects_overflowing_timestamp_differences_without_negative_duration() {
        let geojson = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "id": "overflow-ts", "timestamps": [-9000000000000000000, 9000000000000000000] },
                "geometry": { "type": "LineString", "coordinates": [[-8.62, 41.15], [-8.619, 41.15]] }
            }]
        }"#;
        // Normalized / 1000 -> [-9e15, +9e15], diff = 1.8e16 fits i64; check direct raw extreme too:
        let raw_trips = vec![Trajectory {
            id: "raw-overflow".to_string(),
            source_format: DatasetFormat::GeoJson,
            points: vec![
                TrajectoryPoint {
                    lat: 41.15,
                    lon: -8.62,
                    timestamp_secs: Some(i64::MIN + 5),
                },
                TrajectoryPoint {
                    lat: 41.15,
                    lon: -8.619,
                    timestamp_secs: Some(i64::MAX - 5),
                },
            ],
        }];
        let res = crate::analytics::validate_config(&AnalysisConfig::default()).expect("cfg");
        let err = crate::analytics::clean_trajectories(&raw_trips, &AnalysisConfig::default(), res);
        assert!(matches!(err, Err(CadMobError::NoValidTrajectories)));
        assert!(
            analyze_dataset(geojson, DatasetFormat::GeoJson, &AnalysisConfig::default()).is_ok()
        );
    }

    #[test]
    fn polygon_detour_avoids_closure_with_visible_connectors() {
        let geojson = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "id": "triangle-cross" },
                "geometry": { "type": "LineString", "coordinates": [[0.0, -0.001], [0.0, 0.003]] }
            }]
        }"#;
        let zone = ClosureZone::Polygon {
            ring: vec![[-0.01, 0.0], [0.01, 0.0], [0.0, 0.001]],
        };
        let impact = simulate_zone_closure(
            geojson,
            DatasetFormat::GeoJson,
            &AnalysisConfig::default(),
            &zone,
        )
        .expect("closure simulation");
        assert_eq!(impact.affected_trips, 1);
        let open_ring = crate::geo_math::normalize_closure_ring(&zone).expect("ring");
        let detour = &impact.detoured_trips[0].detoured_coordinates;
        assert!(detour.len() >= 3);
        for seg in detour.windows(2) {
            assert!(
                !crate::geo_math::segment_intersects_polygon(seg[0], seg[1], &open_ring),
                "detour segment {:?} -> {:?} unexpectedly intersected closure zone",
                seg[0],
                seg[1]
            );
        }
    }

    #[test]
    fn detour_distance_reports_actual_returned_geometry_length() {
        let geojson = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "id": "zigzag-inside" },
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[-0.02, 0.0], [-0.009, -0.009], [0.009, 0.009], [-0.009, 0.009], [0.009, -0.009], [0.02, 0.0]]
                }
            }]
        }"#;
        let zone = ClosureZone::Bbox {
            min_lon: -0.01,
            min_lat: -0.01,
            max_lon: 0.01,
            max_lat: 0.01,
        };
        let impact = simulate_zone_closure(
            geojson,
            DatasetFormat::GeoJson,
            &AnalysisConfig::default(),
            &zone,
        )
        .expect("closure");
        let detoured = &impact.detoured_trips[0];
        let expected = crate::geo_math::polyline_distance_km(&detoured.detoured_coordinates);
        assert!(
            (detoured.detour_distance_km - expected).abs() < 0.01,
            "reported {} vs actual {}",
            detoured.detour_distance_km,
            expected
        );
        assert_eq!(detoured.detour_delta_km, 0.0);
    }

    #[test]
    fn stay_centroid_in_unvisited_cell_still_appears_in_hotspots() {
        let geojson = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "id": "split-cell-stay", "timestamps": [0, 180] },
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[-8.62439987, 41.15344723], [-8.62360758, 41.15458959]]
                }
            }]
        }"#;
        let report = analyze_dataset(geojson, DatasetFormat::GeoJson, &AnalysisConfig::default())
            .expect("should analyze");
        assert_eq!(report.stay_points.len(), 1);
        let stay_cell = &report.stay_points[0].cell_id;
        let hotspot = report
            .hotspots
            .iter()
            .find(|h| &h.cell_id == stay_cell)
            .expect("stay centroid cell must be recorded in hotspots");
        assert_eq!(hotspot.stay_count, 1);
    }

    #[test]
    fn handles_i64_min_timestamp_and_untimed_endpoint_scope_safely() {
        let geojson = r#"{
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": { "id": "i64-min-ts", "timestamps": [-9223372036854775808, -9223372036854700000] },
                    "geometry": { "type": "LineString", "coordinates": [[-8.62, 41.15], [-8.619, 41.15]] }
                },
                {
                    "type": "Feature",
                    "properties": { "id": "untimed-start", "timestamps": [null, 1000, 1060] },
                    "geometry": { "type": "LineString", "coordinates": [[0.0, 0.0], [1.0, 0.0], [1.001, 0.0]] }
                }
            ]
        }"#;
        let report = analyze_dataset(geojson, DatasetFormat::GeoJson, &AnalysisConfig::default())
            .expect("should handle i64::MIN without panic");
        let untimed_start = report
            .trips
            .iter()
            .find(|t| t.id == "untimed-start")
            .expect("untimed-start trip retained");
        assert_eq!(untimed_start.coordinates.len(), 3);
        assert_eq!(untimed_start.duration_secs, None);
        assert_eq!(untimed_start.mean_speed_kmh, None);
    }
}
