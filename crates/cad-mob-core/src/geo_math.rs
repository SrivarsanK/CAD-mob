use crate::error::CadMobError;
use crate::model::ClosureZone;

const EARTH_RADIUS_METERS: f64 = 6_371_008.8;

pub fn is_valid_coord(lat: f64, lon: f64) -> bool {
    lat.is_finite()
        && lon.is_finite()
        && (-90.0..=90.0).contains(&lat)
        && (-180.0..=180.0).contains(&lon)
}

/// Spherical Haversine distance in meters between two WGS-84 points.
pub fn haversine_meters(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let d_lat = (lat2 - lat1).to_radians();
    let d_lon = (lon2 - lon1).to_radians();
    let r_lat1 = lat1.to_radians();
    let r_lat2 = lat2.to_radians();

    let sin_dlat = (d_lat * 0.5).sin();
    let sin_dlon = (d_lon * 0.5).sin();
    let a = sin_dlat * sin_dlat + r_lat1.cos() * r_lat2.cos() * sin_dlon * sin_dlon;
    let c = 2.0 * a.clamp(0.0, 1.0).sqrt().asin();
    EARTH_RADIUS_METERS * c
}

/// Total polyline length in kilometers over `[lon, lat]` coordinates.
pub fn polyline_distance_km(coords: &[[f64; 2]]) -> f64 {
    if coords.len() < 2 {
        return 0.0;
    }
    let meters: f64 = coords
        .windows(2)
        .map(|w| haversine_meters(w[0][1], w[0][0], w[1][1], w[1][0]))
        .sum();
    meters / 1_000.0
}

/// Validates a closure zone and returns an open CCW-oriented vertex ring `[lon, lat]`.
pub fn normalize_closure_ring(zone: &ClosureZone) -> Result<Vec<[f64; 2]>, CadMobError> {
    match zone {
        ClosureZone::Bbox {
            min_lon,
            min_lat,
            max_lon,
            max_lat,
        } => {
            if !is_valid_coord(*min_lat, *min_lon) || !is_valid_coord(*max_lat, *max_lon) {
                return Err(CadMobError::InvalidClosureZone(
                    "bounding box coordinates out of WGS-84 bounds".to_string(),
                ));
            }
            if min_lon >= max_lon || min_lat >= max_lat {
                return Err(CadMobError::InvalidClosureZone(
                    "bounding box requires min_lon < max_lon and min_lat < max_lat".to_string(),
                ));
            }
            Ok(vec![
                [*min_lon, *min_lat],
                [*max_lon, *min_lat],
                [*max_lon, *max_lat],
                [*min_lon, *max_lat],
            ])
        }
        ClosureZone::Polygon { ring } => {
            let mut vertices: Vec<[f64; 2]> = Vec::with_capacity(ring.len());
            for &[lon, lat] in ring {
                if !is_valid_coord(lat, lon) {
                    return Err(CadMobError::InvalidClosureZone(
                        "polygon contains non-finite or out-of-range coordinate".to_string(),
                    ));
                }
                if vertices.last().is_some_and(|last| {
                    (last[0] - lon).abs() < 1e-12 && (last[1] - lat).abs() < 1e-12
                }) {
                    continue;
                }
                vertices.push([lon, lat]);
            }
            if vertices.len() >= 2 {
                let first = vertices[0];
                let last = vertices[vertices.len() - 1];
                if (first[0] - last[0]).abs() < 1e-12 && (first[1] - last[1]).abs() < 1e-12 {
                    vertices.pop();
                }
            }
            if vertices.len() < 3 {
                return Err(CadMobError::InvalidClosureZone(
                    "polygon closure zone requires at least 3 distinct vertices".to_string(),
                ));
            }
            if signed_area(&vertices).abs() < 1e-14 {
                return Err(CadMobError::InvalidClosureZone(
                    "polygon closure zone has zero area".to_string(),
                ));
            }
            if signed_area(&vertices) < 0.0 {
                vertices.reverse();
            }
            Ok(vertices)
        }
    }
}

pub fn closed_ring(open_ring: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let mut out = open_ring.to_vec();
    if let Some(&first) = open_ring.first() {
        out.push(first);
    }
    out
}

fn signed_area(ring: &[[f64; 2]]) -> f64 {
    let n = ring.len();
    if n < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    sum * 0.5
}

/// Ray-casting point-in-polygon check (includes boundary points).
pub fn point_in_polygon(point: [f64; 2], ring: &[[f64; 2]]) -> bool {
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let [px, py] = point;
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let a = ring[j];
        let b = ring[i];
        if point_on_segment(point, a, b) {
            return true;
        }
        let intersects = ((b[1] > py) != (a[1] > py))
            && (px < (a[0] - b[0]) * (py - b[1]) / (a[1] - b[1]) + b[0]);
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn point_on_segment(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> bool {
    let cross = (p[1] - a[1]) * (b[0] - a[0]) - (p[0] - a[0]) * (b[1] - a[1]);
    if cross.abs() > 1e-11 {
        return false;
    }
    let min_x = a[0].min(b[0]) - 1e-11;
    let max_x = a[0].max(b[0]) + 1e-11;
    let min_y = a[1].min(b[1]) - 1e-11;
    let max_y = a[1].max(b[1]) + 1e-11;
    p[0] >= min_x && p[0] <= max_x && p[1] >= min_y && p[1] <= max_y
}

fn orientation(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> i8 {
    let val = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
    if val.abs() <= 1e-12 {
        0
    } else if val > 0.0 {
        1
    } else {
        -1
    }
}

pub fn segments_intersect(p1: [f64; 2], q1: [f64; 2], p2: [f64; 2], q2: [f64; 2]) -> bool {
    let o1 = orientation(p1, q1, p2);
    let o2 = orientation(p1, q1, q2);
    let o3 = orientation(p2, q2, p1);
    let o4 = orientation(p2, q2, q1);

    if o1 != o2 && o3 != o4 {
        return true;
    }
    if o1 == 0 && point_on_segment(p2, p1, q1) {
        return true;
    }
    if o2 == 0 && point_on_segment(q2, p1, q1) {
        return true;
    }
    if o3 == 0 && point_on_segment(p1, p2, q2) {
        return true;
    }
    if o4 == 0 && point_on_segment(q1, p2, q2) {
        return true;
    }
    false
}

/// Checks if a segment `a -> b` enters or crosses a polygon (or bounding box).
pub fn segment_intersects_polygon(a: [f64; 2], b: [f64; 2], ring: &[[f64; 2]]) -> bool {
    if point_in_polygon(a, ring) || point_in_polygon(b, ring) {
        return true;
    }
    let n = ring.len();
    for i in 0..n {
        let edge_start = ring[i];
        let edge_end = ring[(i + 1) % n];
        if segments_intersect(a, b, edge_start, edge_end) {
            return true;
        }
    }
    false
}

/// Builds a convex hull expanded radially from its centroid by `clearance_deg`
/// so geometric perimeter detours stay cleanly outside the closed zone.
pub fn build_clearance_ring(ring: &[[f64; 2]], clearance_deg: f64) -> Vec<[f64; 2]> {
    let hull = convex_hull(ring);
    let n = hull.len();
    if n < 3 {
        return ring.to_vec();
    }
    let (cx, cy) = hull
        .iter()
        .fold((0.0, 0.0), |acc, p| (acc.0 + p[0], acc.1 + p[1]));
    let cx = cx / n as f64;
    let cy = cy / n as f64;

    hull.into_iter()
        .map(|[x, y]| {
            let dx = x - cx;
            let dy = y - cy;
            let dist = (dx * dx + dy * dy).sqrt().max(1e-9);
            let nx = (x + (dx / dist) * clearance_deg).clamp(-180.0, 180.0);
            let ny = (y + (dy / dist) * clearance_deg).clamp(-90.0, 90.0);
            [nx, ny]
        })
        .collect()
}

fn convex_hull(points: &[[f64; 2]]) -> Vec<[f64; 2]> {
    if points.len() <= 3 {
        return points.to_vec();
    }
    let mut pts = points.to_vec();
    pts.sort_by(|a, b| a[0].total_cmp(&b[0]).then_with(|| a[1].total_cmp(&b[1])));
    pts.dedup_by(|a, b| (a[0] - b[0]).abs() < 1e-12 && (a[1] - b[1]).abs() < 1e-12);
    if pts.len() <= 3 {
        return pts;
    }

    let cross = |o: [f64; 2], a: [f64; 2], b: [f64; 2]| -> f64 {
        (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    };

    let mut lower: Vec<[f64; 2]> = Vec::new();
    for &p in &pts {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], p) <= 0.0 {
            lower.pop();
        }
        lower.push(p);
    }

    let mut upper: Vec<[f64; 2]> = Vec::new();
    for &p in pts.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], p) <= 0.0 {
            upper.pop();
        }
        upper.push(p);
    }

    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn haversine_matches_known_porto_distance() {
        // Porto Sao Bento to Casa da Musica (~2.25 km)
        let d = haversine_meters(41.1456, -8.6109, 41.1589, -8.6307);
        assert!((d - 2225.0).abs() < 60.0, "got {d}");
    }

    #[test]
    fn detects_segment_crossing_bbox_without_vertices_inside() {
        let ring = normalize_closure_ring(&ClosureZone::Bbox {
            min_lon: -8.62,
            min_lat: 41.145,
            max_lon: -8.61,
            max_lat: 41.155,
        })
        .expect("valid bbox");
        assert!(segment_intersects_polygon(
            [-8.63, 41.15],
            [-8.60, 41.15],
            &ring
        ));
        assert!(!segment_intersects_polygon(
            [-8.63, 41.16],
            [-8.60, 41.16],
            &ring
        ));
    }
}
