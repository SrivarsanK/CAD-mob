use std::collections::{BTreeMap, BTreeSet};

use h3o::{CellIndex, LatLng, Resolution};

use crate::error::CadMobError;
use crate::geo_math::{haversine_meters, is_valid_coord};
use crate::model::{
    AnalysisConfig, AnalysisReport, BoundingBox, CleaningStats, CorridorFlow, DatasetFormat,
    DistributionStats, HistogramBin, HotspotCell, OdPair, RenderedTrip, StayPoint, Trajectory,
    TrajectoryPoint,
};

#[derive(Debug, Clone)]
pub(crate) struct CleanedTrip {
    pub id: String,
    pub points: Vec<TrajectoryPoint>,
    pub cells: Vec<CellIndex>,
    pub distance_km: f64,
    pub duration_secs: Option<f64>,
    pub mean_speed_kmh: Option<f64>,
    pub segment_speeds_kmh: Vec<f64>,
}

pub(crate) fn validate_config(config: &AnalysisConfig) -> Result<Resolution, CadMobError> {
    if !config.max_speed_kmh.is_finite() || config.max_speed_kmh <= 0.0 {
        return Err(CadMobError::InvalidConfig(
            "max_speed_kmh must be a positive finite number".to_string(),
        ));
    }
    if config.min_points_per_trip < 2 {
        return Err(CadMobError::InvalidConfig(
            "min_points_per_trip must be at least 2".to_string(),
        ));
    }
    if !config.stay_radius_meters.is_finite() || config.stay_radius_meters <= 0.0 {
        return Err(CadMobError::InvalidConfig(
            "stay_radius_meters must be positive".to_string(),
        ));
    }
    if config.stay_min_duration_secs <= 0 {
        return Err(CadMobError::InvalidConfig(
            "stay_min_duration_secs must be positive".to_string(),
        ));
    }
    if !(5..=10).contains(&config.h3_resolution) {
        return Err(CadMobError::InvalidConfig(
            "h3_resolution must be between 5 and 10".to_string(),
        ));
    }
    Resolution::try_from(config.h3_resolution)
        .map_err(|_| CadMobError::InvalidConfig("invalid H3 resolution".to_string()))
}

pub(crate) fn clean_trajectories(
    raw: &[Trajectory],
    config: &AnalysisConfig,
    resolution: Resolution,
) -> Result<(Vec<CleanedTrip>, CleaningStats), CadMobError> {
    let mut stats = CleaningStats {
        raw_trips: raw.len(),
        ..CleaningStats::default()
    };

    let mut cleaned = Vec::with_capacity(raw.len());

    for traj in raw {
        stats.raw_points += traj.points.len();
        let mut kept: Vec<TrajectoryPoint> = Vec::with_capacity(traj.points.len());
        let mut cells: Vec<CellIndex> = Vec::with_capacity(traj.points.len());
        let mut segment_speeds_kmh: Vec<f64> = Vec::new();
        let mut total_meters = 0.0;
        let mut last_timed_point: Option<TrajectoryPoint> = None;

        for &pt in &traj.points {
            if !is_valid_coord(pt.lat, pt.lon) {
                stats.dropped_invalid_coords += 1;
                continue;
            }
            let Ok(latlng) = LatLng::new(pt.lat, pt.lon) else {
                stats.dropped_invalid_coords += 1;
                continue;
            };

            let mut checked_speed_kmh: Option<f64> = None;
            if let Some(curr_t) = pt.timestamp_secs
                && let Some(prev_timed) = last_timed_point
                && let Some(prev_t) = prev_timed.timestamp_secs
            {
                let Some(dt_i64) = curr_t.checked_sub(prev_t) else {
                    stats.dropped_duplicate_timestamps += 1;
                    continue;
                };
                if dt_i64 <= 0 {
                    stats.dropped_duplicate_timestamps += 1;
                    continue;
                }
                let dt_secs = dt_i64 as f64;
                if let Some(&prev) = kept.last()
                    && prev.timestamp_secs == Some(prev_t)
                {
                    let seg_meters = haversine_meters(prev.lat, prev.lon, pt.lat, pt.lon);
                    let speed_kmh = (seg_meters / 1_000.0) / (dt_secs / 3_600.0);
                    if !speed_kmh.is_finite() || speed_kmh > config.max_speed_kmh {
                        stats.dropped_speed_outliers += 1;
                        continue;
                    }
                    checked_speed_kmh = Some(speed_kmh);
                }
            }

            if let Some(&prev) = kept.last() {
                total_meters += haversine_meters(prev.lat, prev.lon, pt.lat, pt.lon);
            }
            if let Some(spd) = checked_speed_kmh {
                segment_speeds_kmh.push(spd);
            }
            if pt.timestamp_secs.is_some() {
                last_timed_point = Some(pt);
            }

            kept.push(pt);
            cells.push(latlng.to_cell(resolution));
        }

        if kept.len() < config.min_points_per_trip {
            stats.dropped_trips += 1;
            continue;
        }

        stats.valid_trips += 1;
        stats.valid_points += kept.len();

        let distance_km = total_meters / 1_000.0;
        let first_ts = kept.iter().find_map(|p| p.timestamp_secs);
        let last_ts = kept.iter().rev().find_map(|p| p.timestamp_secs);
        let duration_secs = match (first_ts, last_ts) {
            (Some(t0), Some(t1)) => t1.checked_sub(t0).filter(|&dt| dt > 0).map(|dt| dt as f64),
            _ => None,
        };
        let mean_speed_kmh = duration_secs.map(|d| distance_km / (d / 3_600.0));

        cleaned.push(CleanedTrip {
            id: traj.id.clone(),
            points: kept,
            cells,
            distance_km,
            duration_secs,
            mean_speed_kmh,
            segment_speeds_kmh,
        });
    }

    if cleaned.is_empty() {
        return Err(CadMobError::NoValidTrajectories);
    }

    Ok((cleaned, stats))
}

pub fn cell_center_lon_lat(cell: CellIndex) -> [f64; 2] {
    let ll = LatLng::from(cell);
    [ll.lng(), ll.lat()]
}

pub fn cell_boundary_lon_lat(cell: CellIndex) -> Vec<[f64; 2]> {
    let boundary = cell.boundary();
    let mut ring: Vec<[f64; 2]> = boundary.iter().map(|ll| [ll.lng(), ll.lat()]).collect();
    if let Some(&first) = ring.first() {
        ring.push(first);
    }
    ring
}

pub(crate) fn analyze_cleaned(
    detected_format: DatasetFormat,
    cleaned: &[CleanedTrip],
    cleaning: CleaningStats,
    config: &AnalysisConfig,
) -> AnalysisReport {
    let mut min_lon = f64::INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut max_lat = f64::NEG_INFINITY;

    let mut distances: Vec<f64> = Vec::with_capacity(cleaned.len());
    let mut durations: Vec<f64> = Vec::new();
    let mut speeds: Vec<f64> = Vec::new();
    let mut total_distance_km = 0.0;

    // OD accumulation: (origin, destination) -> (count, dist_sum, dur_sum, dur_count)
    let mut od_acc: BTreeMap<(CellIndex, CellIndex), (usize, f64, f64, usize)> = BTreeMap::new();
    // Corridor accumulation: (from, to) -> (traversals, unique_trips, speed_sum, speed_count)
    let mut corridor_acc: BTreeMap<(CellIndex, CellIndex), (usize, usize, f64, usize)> =
        BTreeMap::new();
    // Hotspot accumulation: cell -> (point_count, trip_count, stay_count, dwell_sum)
    let mut cell_acc: BTreeMap<CellIndex, (usize, usize, usize, f64)> = BTreeMap::new();
    let mut stay_points: Vec<StayPoint> = Vec::new();

    for trip in cleaned {
        total_distance_km += trip.distance_km;
        distances.push(trip.distance_km);
        if let Some(d) = trip.duration_secs {
            durations.push(d);
        }
        speeds.extend_from_slice(&trip.segment_speeds_kmh);

        let mut trip_unique_cells: BTreeSet<CellIndex> = BTreeSet::new();
        for (pt, &cell) in trip.points.iter().zip(trip.cells.iter()) {
            min_lon = min_lon.min(pt.lon);
            min_lat = min_lat.min(pt.lat);
            max_lon = max_lon.max(pt.lon);
            max_lat = max_lat.max(pt.lat);

            let entry = cell_acc.entry(cell).or_insert((0, 0, 0, 0.0));
            entry.0 += 1;
            trip_unique_cells.insert(cell);
        }
        for cell in trip_unique_cells {
            if let Some(entry) = cell_acc.get_mut(&cell) {
                entry.1 += 1;
            }
        }

        // OD pair
        if let (Some(&origin), Some(&dest)) = (trip.cells.first(), trip.cells.last()) {
            let entry = od_acc.entry((origin, dest)).or_insert((0, 0.0, 0.0, 0));
            entry.0 += 1;
            entry.1 += trip.distance_km;
            if let Some(dur) = trip.duration_secs {
                entry.2 += dur;
                entry.3 += 1;
            }
        }

        // Corridor transitions across distinct consecutive H3 cells
        let mut seen_corridors_in_trip: BTreeSet<(CellIndex, CellIndex)> = BTreeSet::new();
        for idx in 1..trip.cells.len() {
            let from = trip.cells[idx - 1];
            let to = trip.cells[idx];
            if from == to {
                continue;
            }
            let entry = corridor_acc.entry((from, to)).or_insert((0, 0, 0.0, 0));
            entry.0 += 1;
            if seen_corridors_in_trip.insert((from, to)) {
                entry.1 += 1;
            }
            let p0 = trip.points[idx - 1];
            let p1 = trip.points[idx];
            if let (Some(t0), Some(t1)) = (p0.timestamp_secs, p1.timestamp_secs)
                && let Some(dt) = t1.checked_sub(t0)
                && dt > 0
            {
                let km = haversine_meters(p0.lat, p0.lon, p1.lat, p1.lon) / 1_000.0;
                let kmh = km / (dt as f64 / 3_600.0);
                if kmh.is_finite() {
                    entry.2 += kmh;
                    entry.3 += 1;
                }
            }
        }

        // Stay-point detection (Zheng et al. sliding dwell window)
        let trip_stays = detect_stay_points(trip, config);
        for stay in trip_stays {
            if let Ok(cell) = stay.cell_id.parse::<CellIndex>() {
                let entry = cell_acc.entry(cell).or_insert((0, 0, 0, 0.0));
                entry.2 += 1;
                entry.3 += stay.duration_secs as f64;
            }
            stay_points.push(stay);
        }
    }

    let total_trips_f = cleaned.len().max(1) as f64;
    let mut od_matrix: Vec<OdPair> = od_acc
        .into_iter()
        .map(|((o, d), (count, dist_sum, dur_sum, dur_n))| OdPair {
            origin_cell: o.to_string(),
            destination_cell: d.to_string(),
            origin_center: cell_center_lon_lat(o),
            destination_center: cell_center_lon_lat(d),
            trip_count: count,
            share_pct: round2((count as f64 / total_trips_f) * 100.0),
            mean_distance_km: round3(dist_sum / count as f64),
            mean_duration_secs: (dur_n > 0).then(|| round1(dur_sum / dur_n as f64)),
        })
        .collect();
    od_matrix.sort_by(|a, b| {
        b.trip_count
            .cmp(&a.trip_count)
            .then_with(|| a.origin_cell.cmp(&b.origin_cell))
            .then_with(|| a.destination_cell.cmp(&b.destination_cell))
    });
    od_matrix.truncate(config.top_k_od);

    let mut corridors: Vec<CorridorFlow> = corridor_acc
        .into_iter()
        .map(
            |((from, to), (traversals, unique_trips, spd_sum, spd_n))| CorridorFlow {
                from_cell: from.to_string(),
                to_cell: to.to_string(),
                from_center: cell_center_lon_lat(from),
                to_center: cell_center_lon_lat(to),
                traversals,
                unique_trips,
                mean_speed_kmh: (spd_n > 0).then(|| round2(spd_sum / spd_n as f64)),
            },
        )
        .collect();
    corridors.sort_by(|a, b| {
        b.traversals
            .cmp(&a.traversals)
            .then_with(|| b.unique_trips.cmp(&a.unique_trips))
            .then_with(|| a.from_cell.cmp(&b.from_cell))
    });
    corridors.truncate(config.top_k_corridors);

    let unique_cells = cell_acc.len();
    let max_points = cell_acc.values().map(|v| v.0).max().unwrap_or(1).max(1) as f64;
    let max_trips = cell_acc.values().map(|v| v.1).max().unwrap_or(1).max(1) as f64;
    let max_stays = cell_acc.values().map(|v| v.2).max().unwrap_or(0) as f64;

    let mut hotspots: Vec<HotspotCell> = cell_acc
        .into_iter()
        .map(|(cell, (pt_count, trip_count, stay_count, dwell_sum))| {
            let p_norm = pt_count as f64 / max_points;
            let t_norm = trip_count as f64 / max_trips;
            let s_norm = if max_stays > 0.0 {
                stay_count as f64 / max_stays
            } else {
                0.0
            };
            let score = if max_stays > 0.0 {
                (0.45 * p_norm + 0.35 * t_norm + 0.20 * s_norm) * 100.0
            } else {
                (0.55 * p_norm + 0.45 * t_norm) * 100.0
            };
            HotspotCell {
                cell_id: cell.to_string(),
                center: cell_center_lon_lat(cell),
                boundary: cell_boundary_lon_lat(cell),
                point_count: pt_count,
                trip_count,
                stay_count,
                mean_dwell_secs: if stay_count > 0 {
                    round1(dwell_sum / stay_count as f64)
                } else {
                    0.0
                },
                density_score: round1(score),
            }
        })
        .collect();
    hotspots.sort_by(|a, b| {
        b.density_score
            .total_cmp(&a.density_score)
            .then_with(|| b.point_count.cmp(&a.point_count))
            .then_with(|| a.cell_id.cmp(&b.cell_id))
    });
    hotspots.truncate(config.top_k_hotspots);

    let trips: Vec<RenderedTrip> = cleaned
        .iter()
        .take(config.max_rendered_trips)
        .map(|t| RenderedTrip {
            id: t.id.clone(),
            coordinates: t.points.iter().map(|p| [p.lon, p.lat]).collect(),
            distance_km: round3(t.distance_km),
            duration_secs: t.duration_secs.map(round1),
            mean_speed_kmh: t.mean_speed_kmh.map(round2),
            origin_cell: t.cells.first().map(ToString::to_string).unwrap_or_default(),
            destination_cell: t.cells.last().map(ToString::to_string).unwrap_or_default(),
        })
        .collect();

    AnalysisReport {
        detected_format,
        h3_resolution: config.h3_resolution,
        cleaning,
        bounds: BoundingBox {
            min_lon,
            min_lat,
            max_lon,
            max_lat,
        },
        total_distance_km: round3(total_distance_km),
        unique_cells,
        distance_km_stats: compute_distribution(&distances, 8),
        duration_secs_stats: compute_distribution(&durations, 8),
        speed_kmh_stats: compute_distribution(&speeds, 8),
        od_matrix,
        corridors,
        hotspots,
        stay_points,
        trips,
    }
}

fn detect_stay_points(trip: &CleanedTrip, config: &AnalysisConfig) -> Vec<StayPoint> {
    let pts = &trip.points;
    let n = pts.len();
    if n < 2 {
        return Vec::new();
    }

    let last_trip_ts = pts.iter().rev().find_map(|p| p.timestamp_secs);
    let mut stays = Vec::new();
    let mut i = 0;
    while i < n {
        let Some(t_start) = pts[i].timestamp_secs else {
            i += 1;
            continue;
        };

        if let Some(t_last) = last_trip_ts
            && t_last
                .checked_sub(t_start)
                .is_none_or(|rem| rem < config.stay_min_duration_secs)
        {
            break;
        }

        let mut j = i + 1;
        while j < n {
            if pts[j].timestamp_secs.is_none() {
                break;
            }
            let dist = haversine_meters(pts[i].lat, pts[i].lon, pts[j].lat, pts[j].lon);
            if dist > config.stay_radius_meters {
                break;
            }
            j += 1;
        }

        let end_idx = j - 1;
        let dwell_secs = if end_idx > i {
            pts[end_idx]
                .timestamp_secs
                .and_then(|t_end| t_end.checked_sub(t_start))
        } else {
            None
        };

        if let Some(duration_secs) = dwell_secs
            && duration_secs >= config.stay_min_duration_secs
        {
            let slice = &pts[i..=end_idx];
            let count = slice.len();
            let mean_lat = slice.iter().map(|p| p.lat).sum::<f64>() / count as f64;
            let mean_lon = slice.iter().map(|p| p.lon).sum::<f64>() / count as f64;
            let cell_id = Resolution::try_from(config.h3_resolution)
                .ok()
                .and_then(|res| {
                    LatLng::new(mean_lat, mean_lon)
                        .ok()
                        .map(|ll| ll.to_cell(res))
                })
                .map(|c| c.to_string())
                .unwrap_or_else(|| trip.cells[i].to_string());

            stays.push(StayPoint {
                trip_id: trip.id.clone(),
                lat: mean_lat,
                lon: mean_lon,
                cell_id,
                duration_secs,
                point_count: count,
            });
            i = j;
        } else if j == n {
            break;
        } else {
            i += 1;
        }
    }
    stays
}

pub(crate) fn compute_distribution(values: &[f64], bin_count: usize) -> DistributionStats {
    if values.is_empty() {
        return DistributionStats::default();
    }

    let mut sorted: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if sorted.is_empty() {
        return DistributionStats::default();
    }
    sorted.sort_by(f64::total_cmp);

    let count = sorted.len();
    let min = sorted[0];
    let max = sorted[count - 1];
    let mean = sorted.iter().sum::<f64>() / count as f64;

    let percentile = |p: f64| -> f64 {
        let idx = ((count - 1) as f64 * p).clamp(0.0, (count - 1) as f64);
        let lo = idx.floor() as usize;
        let hi = idx.ceil() as usize;
        if lo == hi {
            sorted[lo]
        } else {
            let frac = idx - lo as f64;
            sorted[lo] + (sorted[hi] - sorted[lo]) * frac
        }
    };

    let bins = bin_count.max(1);
    let span = max - min;
    let histogram = if span <= 1e-12 {
        vec![HistogramBin {
            min: round2(min),
            max: round2(max),
            count,
        }]
    } else {
        let width = span / bins as f64;
        let mut counts = vec![0usize; bins];
        for &v in &sorted {
            let b = (((v - min) / width).floor() as usize).min(bins - 1);
            counts[b] += 1;
        }
        counts
            .into_iter()
            .enumerate()
            .map(|(i, c)| HistogramBin {
                min: round2(min + i as f64 * width),
                max: round2(min + (i + 1) as f64 * width),
                count: c,
            })
            .collect()
    };

    DistributionStats {
        count,
        min: round2(min),
        mean: round2(mean),
        median: round2(percentile(0.50)),
        p90: round2(percentile(0.90)),
        p95: round2(percentile(0.95)),
        max: round2(max),
        histogram,
    }
}

pub(crate) fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

pub(crate) fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

pub(crate) fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}
