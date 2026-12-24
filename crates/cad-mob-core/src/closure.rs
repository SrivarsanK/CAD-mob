use std::collections::{BTreeMap, BTreeSet};

use h3o::{CellIndex, LatLng, Resolution};

use crate::analytics::{CleanedTrip, cell_center_lon_lat, round2, round3};
use crate::error::CadMobError;
use crate::geo_math::{
    build_clearance_ring, closed_ring, haversine_meters, normalize_closure_ring, point_in_polygon,
    polyline_distance_km, segment_intersects_polygon,
};
use crate::model::{
    ClosureImpactReport, ClosureZone, CorridorRedistribution, DatasetFormat, DetouredTrip,
    ImpactedOdPair,
};

/// Clearance buffer (~80 meters at mid-latitudes) outside the closure perimeter
/// so detoured geometry passes cleanly outside the blocked zone.
const DETOUR_CLEARANCE_DEG: f64 = 0.0008;
const MAX_DETOURED_TRIPS_OUTPUT: usize = 150;
const MAX_REDISTRIBUTION_ROWS: usize = 30;

pub(crate) fn compute_closure_impact(
    detected_format: DatasetFormat,
    cleaned: &[CleanedTrip],
    zone: &ClosureZone,
    resolution: Resolution,
) -> Result<ClosureImpactReport, CadMobError> {
    let open_ring = normalize_closure_ring(zone)?;
    let zone_polygon = closed_ring(&open_ring);
    let clearance_ring = build_clearance_ring(&open_ring, DETOUR_CLEARANCE_DEG);

    let mut blocked_cells: BTreeSet<CellIndex> = BTreeSet::new();
    // Sample zone vertices + centroid into blocked_cells so even sparse zones report blocked H3 cells.
    let (cx, cy) = open_ring
        .iter()
        .fold((0.0, 0.0), |acc, p| (acc.0 + p[0], acc.1 + p[1]));
    let centroid = [cx / open_ring.len() as f64, cy / open_ring.len() as f64];
    for &[lon, lat] in open_ring.iter().chain(std::iter::once(&centroid)) {
        if let Ok(ll) = LatLng::new(lat, lon) {
            blocked_cells.insert(ll.to_cell(resolution));
        }
    }

    // OD totals and affected counters
    let mut od_totals: BTreeMap<(CellIndex, CellIndex), usize> = BTreeMap::new();
    let mut od_affected: BTreeMap<(CellIndex, CellIndex), (usize, f64)> = BTreeMap::new();

    // Baseline vs post-closure corridor counts
    let mut baseline_corridors: BTreeMap<(CellIndex, CellIndex), usize> = BTreeMap::new();
    let mut post_corridors: BTreeMap<(CellIndex, CellIndex), usize> = BTreeMap::new();

    let mut affected_trip_ids = Vec::new();
    let mut detoured_trips = Vec::new();
    let mut baseline_affected_distance_km = 0.0;
    let mut detour_distance_km = 0.0;

    for trip in cleaned {
        if let (Some(&o), Some(&d)) = (trip.cells.first(), trip.cells.last()) {
            *od_totals.entry((o, d)).or_insert(0) += 1;
        }
        record_corridors(&trip.cells, &mut baseline_corridors);

        let coords: Vec<[f64; 2]> = trip.points.iter().map(|p| [p.lon, p.lat]).collect();
        let mut is_affected = false;

        for (idx, &coord) in coords.iter().enumerate() {
            if point_in_polygon(coord, &open_ring) {
                is_affected = true;
                blocked_cells.insert(trip.cells[idx]);
            }
        }
        for seg in coords.windows(2) {
            if segment_intersects_polygon(seg[0], seg[1], &open_ring) {
                is_affected = true;
                let mid = [(seg[0][0] + seg[1][0]) * 0.5, (seg[0][1] + seg[1][1]) * 0.5];
                if point_in_polygon(mid, &open_ring)
                    && let Ok(ll) = LatLng::new(mid[1], mid[0])
                {
                    blocked_cells.insert(ll.to_cell(resolution));
                }
            }
        }

        if !is_affected {
            record_corridors(&trip.cells, &mut post_corridors);
            continue;
        }

        affected_trip_ids.push(trip.id.clone());
        let detoured_coords = reroute_around_zone(&coords, &open_ring, &clearance_ring);
        let detoured_cells = coords_to_cells(&detoured_coords, resolution);
        record_corridors(&detoured_cells, &mut post_corridors);

        let base_km = trip.distance_km;
        let detour_km = polyline_distance_km(&detoured_coords);
        let delta_km = (detour_km - base_km).max(0.0);

        baseline_affected_distance_km += base_km;
        detour_distance_km += detour_km;

        if let (Some(&o), Some(&d)) = (trip.cells.first(), trip.cells.last()) {
            let entry = od_affected.entry((o, d)).or_insert((0, 0.0));
            entry.0 += 1;
            entry.1 += delta_km;
        }

        if detoured_trips.len() < MAX_DETOURED_TRIPS_OUTPUT {
            detoured_trips.push(DetouredTrip {
                id: trip.id.clone(),
                baseline_distance_km: round3(base_km),
                detour_distance_km: round3(detour_km),
                detour_delta_km: round3(delta_km),
                original_coordinates: coords,
                detoured_coordinates: detoured_coords,
            });
        }
    }

    let total_trips = cleaned.len();
    let affected_trips = affected_trip_ids.len();
    let unaffected_trips = total_trips.saturating_sub(affected_trips);
    let affected_share_pct = if total_trips > 0 {
        round2((affected_trips as f64 / total_trips as f64) * 100.0)
    } else {
        0.0
    };

    let detour_delta_km = (detour_distance_km - baseline_affected_distance_km).max(0.0);
    let detour_overhead_pct = if baseline_affected_distance_km > 1e-9 {
        round2((detour_delta_km / baseline_affected_distance_km) * 100.0)
    } else {
        0.0
    };

    let mut impacted_od_pairs: Vec<ImpactedOdPair> = od_affected
        .into_iter()
        .map(|((o, d), (aff_count, delta_sum))| {
            let total_od = *od_totals.get(&(o, d)).unwrap_or(&aff_count);
            ImpactedOdPair {
                origin_cell: o.to_string(),
                destination_cell: d.to_string(),
                origin_center: cell_center_lon_lat(o),
                destination_center: cell_center_lon_lat(d),
                total_trips: total_od,
                affected_trips: aff_count,
                affected_share_pct: round2((aff_count as f64 / total_od.max(1) as f64) * 100.0),
                mean_detour_delta_km: round3(delta_sum / aff_count.max(1) as f64),
            }
        })
        .collect();
    impacted_od_pairs.sort_by(|a, b| {
        b.affected_trips
            .cmp(&a.affected_trips)
            .then_with(|| b.mean_detour_delta_km.total_cmp(&a.mean_detour_delta_km))
            .then_with(|| a.origin_cell.cmp(&b.origin_cell))
    });
    impacted_od_pairs.truncate(25);

    let all_corridor_keys: BTreeSet<(CellIndex, CellIndex)> = baseline_corridors
        .keys()
        .chain(post_corridors.keys())
        .copied()
        .collect();

    let mut corridor_redistribution: Vec<CorridorRedistribution> = all_corridor_keys
        .into_iter()
        .filter_map(|(from, to)| {
            let base = *baseline_corridors.get(&(from, to)).unwrap_or(&0);
            let post = *post_corridors.get(&(from, to)).unwrap_or(&0);
            let delta = post as i64 - base as i64;
            if delta == 0 {
                return None;
            }
            Some(CorridorRedistribution {
                from_cell: from.to_string(),
                to_cell: to.to_string(),
                from_center: cell_center_lon_lat(from),
                to_center: cell_center_lon_lat(to),
                baseline_traversals: base,
                post_closure_traversals: post,
                delta,
            })
        })
        .collect();
    corridor_redistribution.sort_by(|a, b| {
        b.delta
            .abs()
            .cmp(&a.delta.abs())
            .then_with(|| a.from_cell.cmp(&b.from_cell))
    });
    corridor_redistribution.truncate(MAX_REDISTRIBUTION_ROWS);

    Ok(ClosureImpactReport {
        detected_format,
        closure_zone: zone.clone(),
        zone_polygon,
        blocked_cells: blocked_cells.into_iter().map(|c| c.to_string()).collect(),
        total_trips,
        affected_trips,
        unaffected_trips,
        affected_share_pct,
        affected_trip_ids,
        baseline_affected_distance_km: round3(baseline_affected_distance_km),
        detour_distance_km: round3(detour_distance_km),
        detour_delta_km: round3(detour_delta_km),
        detour_overhead_pct,
        impacted_od_pairs,
        corridor_redistribution,
        detoured_trips,
    })
}

fn record_corridors(cells: &[CellIndex], acc: &mut BTreeMap<(CellIndex, CellIndex), usize>) {
    for pair in cells.windows(2) {
        if pair[0] != pair[1] {
            *acc.entry((pair[0], pair[1])).or_insert(0) += 1;
        }
    }
}

fn coords_to_cells(coords: &[[f64; 2]], resolution: Resolution) -> Vec<CellIndex> {
    coords
        .iter()
        .filter_map(|&[lon, lat]| LatLng::new(lat, lon).ok().map(|ll| ll.to_cell(resolution)))
        .collect()
}

/// Replaces blocked spans of a polyline with the shorter clockwise/counterclockwise
/// bypass along `clearance_ring`.
fn reroute_around_zone(
    coords: &[[f64; 2]],
    open_ring: &[[f64; 2]],
    clearance_ring: &[[f64; 2]],
) -> Vec<[f64; 2]> {
    if coords.len() < 2 || clearance_ring.len() < 3 {
        return coords.to_vec();
    }

    let mut out: Vec<[f64; 2]> = Vec::with_capacity(coords.len() + clearance_ring.len());
    let mut i = 0;

    while i < coords.len() {
        let p = coords[i];
        let p_inside = point_in_polygon(p, open_ring);

        if !p_inside {
            push_dedup(&mut out, p);
            if i + 1 < coords.len() {
                let next = coords[i + 1];
                let next_inside = point_in_polygon(next, open_ring);
                if !next_inside && segment_intersects_polygon(p, next, open_ring) {
                    // Direct segment crosses the zone without a vertex inside.
                    let bypass = shortest_perimeter_path(p, next, open_ring, clearance_ring);
                    for bp in bypass {
                        push_dedup(&mut out, bp);
                    }
                }
            }
            i += 1;
            continue;
        }

        // Collect contiguous run of inside points [i..j)
        let start_inside = i;
        while i < coords.len() && point_in_polygon(coords[i], open_ring) {
            i += 1;
        }

        let entry_anchor = if start_inside > 0 {
            coords[start_inside - 1]
        } else {
            nearest_ring_vertex(coords[start_inside], clearance_ring)
        };
        let exit_anchor = if i < coords.len() {
            coords[i]
        } else {
            nearest_ring_vertex(coords[i - 1], clearance_ring)
        };

        let bypass = shortest_perimeter_path(entry_anchor, exit_anchor, open_ring, clearance_ring);
        for bp in bypass {
            push_dedup(&mut out, bp);
        }
    }

    out
}

fn nearest_ring_vertex(point: [f64; 2], ring: &[[f64; 2]]) -> [f64; 2] {
    ring[nearest_ring_index(point, ring)]
}

fn nearest_ring_index(point: [f64; 2], ring: &[[f64; 2]]) -> usize {
    let mut best_idx = 0;
    let mut best_dist = f64::INFINITY;
    for (idx, &v) in ring.iter().enumerate() {
        let d = haversine_meters(point[1], point[0], v[1], v[0]);
        if d < best_dist {
            best_dist = d;
            best_idx = idx;
        }
    }
    best_idx
}

fn visible_ring_indices(
    anchor: [f64; 2],
    open_ring: &[[f64; 2]],
    clearance_ring: &[[f64; 2]],
) -> Vec<usize> {
    let visible: Vec<usize> = clearance_ring
        .iter()
        .enumerate()
        .filter_map(|(idx, &v)| (!segment_intersects_polygon(anchor, v, open_ring)).then_some(idx))
        .collect();
    if visible.is_empty() {
        vec![nearest_ring_index(anchor, clearance_ring)]
    } else {
        visible
    }
}

fn shortest_perimeter_path(
    entry: [f64; 2],
    exit: [f64; 2],
    open_ring: &[[f64; 2]],
    clearance_ring: &[[f64; 2]],
) -> Vec<[f64; 2]> {
    let n = clearance_ring.len();
    let start_candidates = visible_ring_indices(entry, open_ring, clearance_ring);
    let end_candidates = visible_ring_indices(exit, open_ring, clearance_ring);

    // Precompute CW perimeter prefix sums and anchor distances once per call.
    let mut prefix = vec![0.0_f64; n + 1];
    for i in 0..n {
        let a = clearance_ring[i];
        let b = clearance_ring[(i + 1) % n];
        prefix[i + 1] = prefix[i] + haversine_meters(a[1], a[0], b[1], b[0]);
    }
    let total_perimeter = prefix[n];

    let entry_dists: Vec<f64> = clearance_ring
        .iter()
        .map(|v| haversine_meters(entry[1], entry[0], v[1], v[0]))
        .collect();
    let exit_dists: Vec<f64> = clearance_ring
        .iter()
        .map(|v| haversine_meters(v[1], v[0], exit[1], exit[0]))
        .collect();

    let mut best: Option<(usize, usize, bool)> = None;
    let mut best_cost = f64::INFINITY;

    for &start_idx in &start_candidates {
        for &end_idx in &end_candidates {
            let (arc_cost, is_cw) = if start_idx == end_idx {
                (0.0, true)
            } else {
                let cw_arc = if end_idx >= start_idx {
                    prefix[end_idx] - prefix[start_idx]
                } else {
                    total_perimeter - (prefix[start_idx] - prefix[end_idx])
                };
                let ccw_arc = (total_perimeter - cw_arc).max(0.0);
                if cw_arc <= ccw_arc {
                    (cw_arc, true)
                } else {
                    (ccw_arc, false)
                }
            };

            let total = entry_dists[start_idx] + arc_cost + exit_dists[end_idx];
            if total < best_cost {
                best_cost = total;
                best = Some((start_idx, end_idx, is_cw));
            }
        }
    }

    let Some((start_idx, end_idx, is_cw)) = best else {
        return vec![nearest_ring_vertex(entry, clearance_ring)];
    };

    let mut path = Vec::new();
    let mut idx = start_idx;
    loop {
        path.push(clearance_ring[idx]);
        if idx == end_idx {
            break;
        }
        idx = if is_cw {
            (idx + 1) % n
        } else {
            (idx + n - 1) % n
        };
    }
    path
}

fn push_dedup(out: &mut Vec<[f64; 2]>, pt: [f64; 2]) {
    if let Some(&last) = out.last()
        && (last[0] - pt[0]).abs() < 1e-10
        && (last[1] - pt[1]).abs() < 1e-10
    {
        return;
    }
    out.push(pt);
}
