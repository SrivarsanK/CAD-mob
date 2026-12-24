use std::collections::BTreeMap;

use serde_json::Value;

use crate::error::CadMobError;
use crate::model::{DatasetFormat, Trajectory, TrajectoryPoint};

const PORTO_STEP_SECONDS: i64 = 15;
const TDRIVE_TRIP_SPLIT_GAP_SECS: i64 = 1_800;

/// Detects format (if `DatasetFormat::Auto`) and parses trajectories.
pub fn parse_trajectories(
    input: &str,
    format: DatasetFormat,
) -> Result<(DatasetFormat, Vec<Trajectory>), CadMobError> {
    let trimmed = input.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Err(CadMobError::EmptyInput);
    }

    let resolved = match format {
        DatasetFormat::Auto => detect_format(trimmed)?,
        explicit => explicit,
    };

    let trajectories = match resolved {
        DatasetFormat::GeoJson => parse_geojson(trimmed)?,
        DatasetFormat::PortoCsv => parse_porto_csv(trimmed)?,
        DatasetFormat::TDriveCsv => parse_tdrive_csv(trimmed)?,
        DatasetFormat::GtfsShapes => parse_gtfs_shapes(trimmed)?,
        DatasetFormat::GtfsStopTimes => parse_gtfs_stop_times(trimmed)?,
        DatasetFormat::Auto => unreachable!("auto format already resolved"),
    };

    if trajectories.is_empty() {
        return Err(CadMobError::NoValidTrajectories);
    }

    Ok((resolved, trajectories))
}

pub fn detect_format(trimmed: &str) -> Result<DatasetFormat, CadMobError> {
    if trimmed.starts_with('{') {
        return Ok(DatasetFormat::GeoJson);
    }

    let first_line = trimmed.lines().next().unwrap_or("").trim();
    let lower = first_line.to_ascii_lowercase();

    if lower.contains("polyline") {
        return Ok(DatasetFormat::PortoCsv);
    }
    if lower.contains("shape_id")
        && lower.contains("shape_pt_lat")
        && lower.contains("shape_pt_lon")
    {
        return Ok(DatasetFormat::GtfsShapes);
    }
    if lower.contains("trip_id") && lower.contains("stop_sequence") {
        return Ok(DatasetFormat::GtfsStopTimes);
    }
    if lower.contains("taxi_id") && lower.contains("lon") && lower.contains("lat") {
        return Ok(DatasetFormat::TDriveCsv);
    }

    // Headerless T-Drive row check: `taxi_id,YYYY-MM-DD HH:MM:SS,lon,lat`
    let cols: Vec<&str> = first_line.split(',').map(str::trim).collect();
    if cols.len() == 4
        && !cols[0].is_empty()
        && parse_timestamp_secs(cols[1]).is_some()
        && cols[2].parse::<f64>().is_ok()
        && cols[3].parse::<f64>().is_ok()
    {
        return Ok(DatasetFormat::TDriveCsv);
    }

    Err(CadMobError::UnsupportedFormat)
}

fn parse_geojson(input: &str) -> Result<Vec<Trajectory>, CadMobError> {
    let root: Value =
        serde_json::from_str(input).map_err(|e| CadMobError::InvalidGeoJson(e.to_string()))?;
    let root_type = root
        .get("type")
        .and_then(Value::as_str)
        .ok_or_else(|| CadMobError::InvalidGeoJson("missing root 'type' field".to_string()))?;

    let mut out = Vec::new();
    match root_type {
        "FeatureCollection" => {
            let features = root
                .get("features")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    CadMobError::InvalidGeoJson(
                        "FeatureCollection missing 'features' array".to_string(),
                    )
                })?;
            for (idx, feature) in features.iter().enumerate() {
                extract_geojson_feature(feature, idx, &mut out)?;
            }
        }
        "Feature" => {
            extract_geojson_feature(&root, 0, &mut out)?;
        }
        "LineString" | "MultiLineString" => {
            extract_geojson_geometry(&root, "geojson-0", None, &mut out)?;
        }
        other => {
            return Err(CadMobError::InvalidGeoJson(format!(
                "unsupported GeoJSON root type '{other}'"
            )));
        }
    }
    Ok(out)
}

fn extract_geojson_feature(
    feature: &Value,
    index: usize,
    out: &mut Vec<Trajectory>,
) -> Result<(), CadMobError> {
    let Some(geometry) = feature.get("geometry") else {
        return Ok(());
    };
    if geometry.is_null() {
        return Ok(());
    }
    let props = feature.get("properties");
    let id = props
        .and_then(|p| {
            p.get("trip_id")
                .or_else(|| p.get("id"))
                .or_else(|| p.get("name"))
        })
        .and_then(|v| match v {
            Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        })
        .or_else(|| {
            feature.get("id").and_then(|v| match v {
                Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
                Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
        })
        .unwrap_or_else(|| format!("geojson-{index}"));

    extract_geojson_geometry(geometry, &id, props, out)
}

fn extract_geojson_geometry(
    geometry: &Value,
    base_id: &str,
    props: Option<&Value>,
    out: &mut Vec<Trajectory>,
) -> Result<(), CadMobError> {
    let geom_type = geometry
        .get("type")
        .and_then(Value::as_str)
        .ok_or_else(|| CadMobError::InvalidGeoJson("geometry missing 'type'".to_string()))?;

    let timestamps_prop: Option<Vec<Option<i64>>> = props
        .and_then(|p| p.get("timestamps"))
        .and_then(Value::as_array)
        .map(|arr| arr.iter().map(parse_json_timestamp).collect());

    let start_ts = props
        .and_then(|p| p.get("start_time").or_else(|| p.get("timestamp")))
        .and_then(parse_json_timestamp);
    let interval_secs = props
        .and_then(|p| p.get("interval_secs"))
        .and_then(Value::as_i64)
        .filter(|&step| step > 0);

    match geom_type {
        "LineString" => {
            let coords = geometry
                .get("coordinates")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    CadMobError::InvalidGeoJson("LineString missing 'coordinates'".to_string())
                })?;
            let points =
                parse_geojson_line(coords, timestamps_prop.as_deref(), start_ts, interval_secs);
            if !points.is_empty() {
                out.push(Trajectory {
                    id: base_id.to_string(),
                    source_format: DatasetFormat::GeoJson,
                    points,
                });
            }
        }
        "MultiLineString" => {
            let lines = geometry
                .get("coordinates")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    CadMobError::InvalidGeoJson("MultiLineString missing 'coordinates'".to_string())
                })?;
            for (part_idx, line) in lines.iter().enumerate() {
                if let Some(coords) = line.as_array() {
                    let points = parse_geojson_line(coords, None, start_ts, interval_secs);
                    if !points.is_empty() {
                        out.push(Trajectory {
                            id: format!("{base_id}-part-{part_idx}"),
                            source_format: DatasetFormat::GeoJson,
                            points,
                        });
                    }
                }
            }
        }
        _ => {
            // Skip non-line geometries inside mixed FeatureCollections (e.g., POI Point markers).
        }
    }
    Ok(())
}

fn parse_geojson_line(
    coords: &[Value],
    timestamps_prop: Option<&[Option<i64>]>,
    start_ts: Option<i64>,
    interval_secs: Option<i64>,
) -> Vec<TrajectoryPoint> {
    let mut points = Vec::with_capacity(coords.len());
    for (idx, coord) in coords.iter().enumerate() {
        let Some(arr) = coord.as_array() else {
            continue;
        };
        if arr.len() < 2 {
            continue;
        }
        let (Some(lon), Some(lat)) = (arr[0].as_f64(), arr[1].as_f64()) else {
            continue;
        };
        let ts = timestamps_prop
            .and_then(|ts_arr| ts_arr.get(idx).copied().flatten())
            .or_else(|| arr.get(3).and_then(parse_json_timestamp))
            .or_else(|| match (start_ts, interval_secs) {
                (Some(start), Some(step)) => Some(start + (idx as i64) * step),
                _ => None,
            });
        points.push(TrajectoryPoint {
            lat,
            lon,
            timestamp_secs: ts,
        });
    }
    points
}

fn parse_porto_csv(input: &str) -> Result<Vec<Trajectory>, CadMobError> {
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(input.as_bytes());

    let headers = reader
        .headers()
        .map_err(|e| CadMobError::CsvParse(e.to_string()))?
        .clone();

    let find_col = |names: &[&str]| -> Option<usize> {
        headers.iter().position(|h| {
            let norm = h.trim().to_ascii_uppercase();
            names.iter().any(|n| norm == *n)
        })
    };

    let polyline_idx = find_col(&["POLYLINE"]).ok_or_else(|| {
        CadMobError::CsvParse("Porto CSV missing required POLYLINE column".to_string())
    })?;
    let trip_id_idx = find_col(&["TRIP_ID", "ID"]);
    let timestamp_idx = find_col(&["TIMESTAMP"]);
    let missing_idx = find_col(&["MISSING_DATA"]);

    let mut trajectories = Vec::new();
    for (row_num, record_res) in reader.records().enumerate() {
        let record = record_res.map_err(|e| CadMobError::CsvParse(e.to_string()))?;

        if let Some(m_idx) = missing_idx
            && let Some(val) = record.get(m_idx)
            && matches!(val.trim().to_ascii_lowercase().as_str(), "true" | "1")
        {
            continue;
        }

        let Some(poly_raw) = record.get(polyline_idx) else {
            continue;
        };
        let poly_trimmed = poly_raw.trim();
        if poly_trimmed.is_empty() || poly_trimmed == "[]" {
            continue;
        }

        let coords: Vec<[f64; 2]> = match serde_json::from_str(poly_trimmed) {
            Ok(c) => c,
            Err(_) => continue,
        };
        if coords.is_empty() {
            continue;
        }

        let base_ts = timestamp_idx
            .and_then(|idx| record.get(idx))
            .and_then(parse_timestamp_secs);

        let id = trip_id_idx
            .and_then(|idx| record.get(idx))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("porto-{}", row_num + 1));

        let points = coords
            .into_iter()
            .enumerate()
            .map(|(i, [lon, lat])| TrajectoryPoint {
                lat,
                lon,
                timestamp_secs: base_ts.map(|t| t + (i as i64) * PORTO_STEP_SECONDS),
            })
            .collect();

        trajectories.push(Trajectory {
            id,
            source_format: DatasetFormat::PortoCsv,
            points,
        });
    }

    Ok(trajectories)
}

fn parse_tdrive_csv(input: &str) -> Result<Vec<Trajectory>, CadMobError> {
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(input.as_bytes());

    let mut grouped: BTreeMap<String, Vec<TrajectoryPoint>> = BTreeMap::new();
    let mut col_order = (0usize, 1usize, 2usize, 3usize); // (taxi_id, timestamp, lon, lat)

    for (row_idx, record_res) in reader.records().enumerate() {
        let record = record_res.map_err(|e| CadMobError::CsvParse(e.to_string()))?;
        if record.len() < 4 {
            continue;
        }

        if row_idx == 0 {
            let lower: Vec<String> = record.iter().map(|s| s.to_ascii_lowercase()).collect();
            let looks_like_header = lower.iter().any(|h| {
                matches!(
                    h.as_str(),
                    "taxi_id"
                        | "id"
                        | "timestamp"
                        | "time"
                        | "lon"
                        | "lng"
                        | "longitude"
                        | "lat"
                        | "latitude"
                )
            });
            if looks_like_header {
                let id_i = lower
                    .iter()
                    .position(|h| matches!(h.as_str(), "taxi_id" | "vehicle_id" | "trip_id" | "id"))
                    .unwrap_or(0);
                let ts_i = lower
                    .iter()
                    .position(|h| matches!(h.as_str(), "timestamp" | "time" | "datetime"))
                    .unwrap_or(1);
                let lon_i = lower
                    .iter()
                    .position(|h| matches!(h.as_str(), "lon" | "lng" | "longitude"))
                    .unwrap_or(2);
                let lat_i = lower
                    .iter()
                    .position(|h| matches!(h.as_str(), "lat" | "latitude"))
                    .unwrap_or(3);
                col_order = (id_i, ts_i, lon_i, lat_i);
                continue;
            }
        }

        let (Some(taxi_id), Some(ts_str), Some(lon_str), Some(lat_str)) = (
            record.get(col_order.0),
            record.get(col_order.1),
            record.get(col_order.2),
            record.get(col_order.3),
        ) else {
            continue;
        };

        let taxi_id = taxi_id.trim();
        if taxi_id.is_empty() {
            continue;
        }
        let (Ok(lon), Ok(lat)) = (lon_str.parse::<f64>(), lat_str.parse::<f64>()) else {
            continue;
        };
        let ts = parse_timestamp_secs(ts_str);
        grouped
            .entry(taxi_id.to_string())
            .or_default()
            .push(TrajectoryPoint {
                lat,
                lon,
                timestamp_secs: ts,
            });
    }

    let mut trajectories = Vec::new();
    for (taxi_id, mut pts) in grouped {
        pts.sort_by_key(|p| p.timestamp_secs.unwrap_or(0));

        // Split into distinct trips when time gaps exceed 30 minutes.
        let mut current: Vec<TrajectoryPoint> = Vec::new();
        let mut segment_num = 1usize;
        for pt in pts {
            if let (Some(prev), Some(curr_t)) = (current.last(), pt.timestamp_secs)
                && let Some(prev_t) = prev.timestamp_secs
                && curr_t
                    .checked_sub(prev_t)
                    .is_some_and(|gap| gap > TDRIVE_TRIP_SPLIT_GAP_SECS)
            {
                let id = format!("tdrive-{taxi_id}-s{segment_num}");
                trajectories.push(Trajectory {
                    id,
                    source_format: DatasetFormat::TDriveCsv,
                    points: std::mem::take(&mut current),
                });
                segment_num += 1;
            }
            current.push(pt);
        }

        if !current.is_empty() {
            let id = if segment_num == 1 {
                format!("tdrive-{taxi_id}")
            } else {
                format!("tdrive-{taxi_id}-s{segment_num}")
            };
            trajectories.push(Trajectory {
                id,
                source_format: DatasetFormat::TDriveCsv,
                points: current,
            });
        }
    }

    Ok(trajectories)
}

fn parse_gtfs_shapes(input: &str) -> Result<Vec<Trajectory>, CadMobError> {
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(input.as_bytes());

    let headers = reader
        .headers()
        .map_err(|e| CadMobError::CsvParse(e.to_string()))?
        .clone();

    let find_col = |name: &str| headers.iter().position(|h| h.eq_ignore_ascii_case(name));
    let shape_id_idx = find_col("shape_id")
        .ok_or_else(|| CadMobError::CsvParse("GTFS shapes.txt missing shape_id".to_string()))?;
    let lat_idx = find_col("shape_pt_lat")
        .ok_or_else(|| CadMobError::CsvParse("GTFS shapes.txt missing shape_pt_lat".to_string()))?;
    let lon_idx = find_col("shape_pt_lon")
        .ok_or_else(|| CadMobError::CsvParse("GTFS shapes.txt missing shape_pt_lon".to_string()))?;
    let seq_idx = find_col("shape_pt_sequence").ok_or_else(|| {
        CadMobError::CsvParse("GTFS shapes.txt missing shape_pt_sequence".to_string())
    })?;

    let mut grouped: BTreeMap<String, Vec<(i64, TrajectoryPoint)>> = BTreeMap::new();
    for record_res in reader.records() {
        let record = record_res.map_err(|e| CadMobError::CsvParse(e.to_string()))?;
        let (Some(shape_id), Some(lat_s), Some(lon_s), Some(seq_s)) = (
            record.get(shape_id_idx),
            record.get(lat_idx),
            record.get(lon_idx),
            record.get(seq_idx),
        ) else {
            continue;
        };
        let (Ok(lat), Ok(lon), Ok(seq)) = (
            lat_s.parse::<f64>(),
            lon_s.parse::<f64>(),
            seq_s.parse::<i64>(),
        ) else {
            continue;
        };
        grouped.entry(shape_id.to_string()).or_default().push((
            seq,
            TrajectoryPoint {
                lat,
                lon,
                timestamp_secs: None,
            },
        ));
    }

    let mut out = Vec::with_capacity(grouped.len());
    for (shape_id, mut pts) in grouped {
        pts.sort_by_key(|(seq, _)| *seq);
        out.push(Trajectory {
            id: shape_id,
            source_format: DatasetFormat::GtfsShapes,
            points: pts.into_iter().map(|(_, p)| p).collect(),
        });
    }
    Ok(out)
}

fn parse_gtfs_stop_times(input: &str) -> Result<Vec<Trajectory>, CadMobError> {
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(input.as_bytes());

    let headers = reader
        .headers()
        .map_err(|e| CadMobError::CsvParse(e.to_string()))?
        .clone();

    let find_col = |names: &[&str]| {
        headers
            .iter()
            .position(|h| names.iter().any(|n| h.eq_ignore_ascii_case(n)))
    };

    let trip_id_idx = find_col(&["trip_id"])
        .ok_or_else(|| CadMobError::CsvParse("GTFS stop_times.txt missing trip_id".to_string()))?;
    let seq_idx = find_col(&["stop_sequence"]).ok_or_else(|| {
        CadMobError::CsvParse("GTFS stop_times.txt missing stop_sequence".to_string())
    })?;
    let lat_idx = find_col(&["stop_lat", "lat", "latitude"]).ok_or_else(|| {
        CadMobError::CsvParse(
            "GTFS stop_times.txt requires stop_lat/stop_lon columns joined from stops.txt"
                .to_string(),
        )
    })?;
    let lon_idx = find_col(&["stop_lon", "lon", "lng", "longitude"]).ok_or_else(|| {
        CadMobError::CsvParse(
            "GTFS stop_times.txt requires stop_lat/stop_lon columns joined from stops.txt"
                .to_string(),
        )
    })?;
    let arrival_idx = find_col(&["arrival_time"]);
    let departure_idx = find_col(&["departure_time"]);

    let mut grouped: BTreeMap<String, Vec<(i64, TrajectoryPoint)>> = BTreeMap::new();
    for record_res in reader.records() {
        let record = record_res.map_err(|e| CadMobError::CsvParse(e.to_string()))?;
        let (Some(trip_id), Some(seq_s), Some(lat_s), Some(lon_s)) = (
            record.get(trip_id_idx),
            record.get(seq_idx),
            record.get(lat_idx),
            record.get(lon_idx),
        ) else {
            continue;
        };
        let (Ok(seq), Ok(lat), Ok(lon)) = (
            seq_s.parse::<i64>(),
            lat_s.parse::<f64>(),
            lon_s.parse::<f64>(),
        ) else {
            continue;
        };
        let ts = arrival_idx
            .and_then(|idx| record.get(idx))
            .and_then(parse_gtfs_hms_secs)
            .or_else(|| {
                departure_idx
                    .and_then(|idx| record.get(idx))
                    .and_then(parse_gtfs_hms_secs)
            });

        grouped.entry(trip_id.to_string()).or_default().push((
            seq,
            TrajectoryPoint {
                lat,
                lon,
                timestamp_secs: ts,
            },
        ));
    }

    let mut out = Vec::with_capacity(grouped.len());
    for (trip_id, mut pts) in grouped {
        pts.sort_by_key(|(seq, _)| *seq);
        out.push(Trajectory {
            id: trip_id,
            source_format: DatasetFormat::GtfsStopTimes,
            points: pts.into_iter().map(|(_, p)| p).collect(),
        });
    }
    Ok(out)
}

fn normalize_unix_timestamp(raw: i64) -> i64 {
    // Convert millisecond timestamps to seconds when magnitude exceeds year 2286 in seconds.
    if raw.unsigned_abs() > 10_000_000_000 {
        raw / 1_000
    } else {
        raw
    }
}

fn parse_json_timestamp(val: &Value) -> Option<i64> {
    match val {
        Value::Number(n) => n
            .as_i64()
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite() && *f >= i64::MIN as f64 && *f <= i64::MAX as f64)
                    .map(|f| f as i64)
            })
            .map(normalize_unix_timestamp),
        Value::String(s) => parse_timestamp_secs(s),
        _ => None,
    }
}

/// Parses unix seconds, ISO-8601 (`YYYY-MM-DD[T ]HH:MM:SS[Z]`), or GTFS `HH:MM:SS`.
pub fn parse_timestamp_secs(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(unix) = s.parse::<i64>() {
        return Some(normalize_unix_timestamp(unix));
    }

    let s = s
        .strip_suffix('Z')
        .or_else(|| s.strip_suffix('z'))
        .unwrap_or(s);
    let (date_part, time_part) = s.split_once('T').or_else(|| s.split_once(' '))?;
    let mut date_iter = date_part.split('-');
    let year: i64 = date_iter.next()?.parse().ok()?;
    let month: u32 = date_iter.next()?.parse().ok()?;
    let day: u32 = date_iter.next()?.parse().ok()?;
    if date_iter.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let time_clean = time_part.split('.').next()?;
    let mut time_iter = time_clean.split(':');
    let hour: i64 = time_iter.next()?.parse().ok()?;
    let minute: i64 = time_iter.next()?.parse().ok()?;
    let second: i64 = time_iter.next().unwrap_or("0").parse().ok()?;
    if !(0..=23).contains(&hour) || !(0..=59).contains(&minute) || !(0..=60).contains(&second) {
        return None;
    }

    let days = days_from_civil(year, month, day);
    Some(days * 86_400 + hour * 3_600 + minute * 60 + second)
}

/// Parses GTFS `HH:MM:SS` times (including hours >= 24 for post-midnight trips).
pub fn parse_gtfs_hms_secs(raw: &str) -> Option<i64> {
    let s = raw.trim();
    let mut parts = s.split(':');
    let h: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let sec: i64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || h < 0 || !(0..=59).contains(&m) || !(0..=59).contains(&sec) {
        return None;
    }
    Some(h * 3_600 + m * 60 + sec)
}

/// Howard Hinnant's civil-from-days inverse: days since 1970-01-01.
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + day as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porto_csv_with_15s_timestamps_and_skips_missing_data() {
        let csv_data = concat!(
            "TRIP_ID,CALL_TYPE,ORIGIN_CALL,ORIGIN_STAND,TAXI_ID,TIMESTAMP,DAY_TYPE,MISSING_DATA,POLYLINE\n",
            "\"1372636858620000589\",\"C\",\"\",\"\",\"20000589\",1372636858,\"A\",False,\"[[-8.618643,41.141412],[-8.618499,41.141376],[-8.620326,41.14251]]\"\n",
            "\"1372636858620000590\",\"C\",\"\",\"\",\"20000590\",1372636900,\"A\",True,\"[[-8.61,41.14],[-8.62,41.15]]\"\n"
        );
        let (fmt, trips) = parse_trajectories(csv_data, DatasetFormat::Auto).expect("parse porto");
        assert_eq!(fmt, DatasetFormat::PortoCsv);
        assert_eq!(trips.len(), 1);
        assert_eq!(trips[0].id, "1372636858620000589");
        assert_eq!(trips[0].points.len(), 3);
        assert_eq!(trips[0].points[0].timestamp_secs, Some(1372636858));
        assert_eq!(trips[0].points[2].timestamp_secs, Some(1372636858 + 30));
    }

    #[test]
    fn parses_headerless_tdrive_and_splits_on_large_gaps() {
        let data = concat!(
            "101,2008-02-02 15:36:08,116.51172,39.92123\n",
            "101,2008-02-02 15:38:08,116.51250,39.92210\n",
            "101,2008-02-02 17:10:00,116.40100,39.90400\n",
            "101,2008-02-02 17:12:00,116.40500,39.90600\n"
        );
        let (fmt, trips) = parse_trajectories(data, DatasetFormat::Auto).expect("parse tdrive");
        assert_eq!(fmt, DatasetFormat::TDriveCsv);
        assert_eq!(trips.len(), 2);
        assert_eq!(trips[0].points.len(), 2);
        assert_eq!(trips[1].points.len(), 2);
    }

    #[test]
    fn parses_gtfs_shapes_sorted_by_sequence() {
        let data = concat!(
            "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n",
            "R1,42.3554,-71.0605,20\n",
            "R1,42.3522,-71.0552,10\n",
            "R1,42.3601,-71.0589,30\n"
        );
        let (fmt, trips) =
            parse_trajectories(data, DatasetFormat::Auto).expect("parse gtfs shapes");
        assert_eq!(fmt, DatasetFormat::GtfsShapes);
        assert_eq!(trips.len(), 1);
        assert!((trips[0].points[0].lat - 42.3522).abs() < 1e-6);
        assert!((trips[0].points[2].lat - 42.3601).abs() < 1e-6);
    }

    #[test]
    fn parses_gtfs_stop_times_with_post_midnight_hours() {
        let data = concat!(
            "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_lat,stop_lon\n",
            "TRIP_LATE,24:05:00,24:05:30,S1,1,40.7505,-73.9934\n",
            "TRIP_LATE,24:12:00,24:12:30,S2,2,40.7580,-73.9855\n"
        );
        let (fmt, trips) =
            parse_trajectories(data, DatasetFormat::Auto).expect("parse gtfs stop_times");
        assert_eq!(fmt, DatasetFormat::GtfsStopTimes);
        assert_eq!(trips.len(), 1);
        assert_eq!(trips[0].points[0].timestamp_secs, Some(24 * 3600 + 300));
        assert_eq!(trips[0].points[1].timestamp_secs, Some(24 * 3600 + 720));
    }

    #[test]
    fn parses_geojson_feature_collection() {
        let data = r#"{
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": { "trip_id": "bike-7", "start_time": 1700000000, "interval_secs": 30 },
                    "geometry": { "type": "LineString", "coordinates": [[-8.62, 41.15], [-8.61, 41.155]] }
                }
            ]
        }"#;
        let (fmt, trips) = parse_trajectories(data, DatasetFormat::Auto).expect("parse geojson");
        assert_eq!(fmt, DatasetFormat::GeoJson);
        assert_eq!(trips.len(), 1);
        assert_eq!(trips[0].id, "bike-7");
        assert_eq!(trips[0].points[1].timestamp_secs, Some(1700000030));
    }
}
