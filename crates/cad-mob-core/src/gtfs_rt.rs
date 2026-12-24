use serde::{Deserialize, Serialize};

use crate::error::CadMobError;

const MAX_NESTING_DEPTH: usize = 8;
const MAX_ENTITIES: usize = 10_000;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct GtfsRtFeed {
    pub version: Option<String>,
    pub timestamp: Option<u64>,
    pub vehicles: Vec<GtfsRtVehicle>,
    pub trip_updates: Vec<GtfsRtTripUpdate>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GtfsRtVehicle {
    pub entity_id: String,
    pub vehicle_id: Option<String>,
    pub label: Option<String>,
    pub trip_id: Option<String>,
    pub route_id: Option<String>,
    pub latitude: f64,
    pub longitude: f64,
    pub bearing: Option<f64>,
    pub speed_mps: Option<f64>,
    pub timestamp: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GtfsRtTripUpdate {
    pub entity_id: String,
    pub trip_id: Option<String>,
    pub route_id: Option<String>,
    pub stop_id: Option<String>,
    pub arrival_delay_secs: Option<i64>,
    pub arrival_time: Option<i64>,
}

/// Decodes a binary GTFS-Realtime `FeedMessage` protobuf without unsafe code or external runtime gadgets.
pub fn decode_gtfs_rt_feed(bytes: &[u8]) -> Result<GtfsRtFeed, CadMobError> {
    if bytes.is_empty() {
        return Err(CadMobError::EmptyInput);
    }

    let mut feed = GtfsRtFeed::default();
    let mut cursor = Cursor::new(bytes);
    let mut has_header = false;

    while !cursor.is_eof() {
        let (field_num, wire_type) = cursor.read_tag()?;
        match (field_num, wire_type) {
            (1, 2) => {
                let slice = cursor.read_bytes()?;
                decode_header(slice, &mut feed)?;
                has_header = true;
            }
            (2, 2) => {
                let slice = cursor.read_bytes()?;
                if feed.vehicles.len() + feed.trip_updates.len() < MAX_ENTITIES {
                    decode_entity(slice, &mut feed)?;
                }
            }
            (_, wt) => cursor.skip_field(wt, 0)?,
        }
    }

    if !has_header || feed.version.as_deref().is_none_or(|v| v.trim().is_empty()) {
        return Err(CadMobError::InvalidConfig(
            "payload is missing a valid GTFS-Realtime FeedHeader version".to_string(),
        ));
    }

    Ok(feed)
}

fn decode_header(bytes: &[u8], feed: &mut GtfsRtFeed) -> Result<(), CadMobError> {
    let mut cursor = Cursor::new(bytes);
    while !cursor.is_eof() {
        let (field_num, wire_type) = cursor.read_tag()?;
        match (field_num, wire_type) {
            (1, 2) => {
                let s = cursor.read_string()?;
                feed.version = Some(s);
            }
            (3, 0) => {
                feed.timestamp = Some(cursor.read_varint()?);
            }
            (_, wt) => cursor.skip_field(wt, 1)?,
        }
    }
    Ok(())
}

fn decode_entity(bytes: &[u8], feed: &mut GtfsRtFeed) -> Result<(), CadMobError> {
    let mut cursor = Cursor::new(bytes);
    let mut entity_id = String::new();
    let mut trip_update_raw: Option<&[u8]> = None;
    let mut vehicle_raw: Option<&[u8]> = None;

    while !cursor.is_eof() {
        let (field_num, wire_type) = cursor.read_tag()?;
        match (field_num, wire_type) {
            (1, 2) => entity_id = cursor.read_string()?,
            (3, 2) => trip_update_raw = Some(cursor.read_bytes()?),
            (4, 2) => vehicle_raw = Some(cursor.read_bytes()?),
            (_, wt) => cursor.skip_field(wt, 1)?,
        }
    }

    if let Some(raw) = vehicle_raw
        && let Some(v) = decode_vehicle(raw, &entity_id)?
    {
        feed.vehicles.push(v);
    }
    if let Some(raw) = trip_update_raw
        && let Some(tu) = decode_trip_update(raw, &entity_id)?
    {
        feed.trip_updates.push(tu);
    }
    Ok(())
}

fn decode_trip_descriptor(bytes: &[u8]) -> Result<(Option<String>, Option<String>), CadMobError> {
    let mut cursor = Cursor::new(bytes);
    let mut trip_id = None;
    let mut route_id = None;
    while !cursor.is_eof() {
        let (field_num, wire_type) = cursor.read_tag()?;
        match (field_num, wire_type) {
            (1, 2) => trip_id = Some(cursor.read_string()?),
            (5, 2) => route_id = Some(cursor.read_string()?),
            (_, wt) => cursor.skip_field(wt, 2)?,
        }
    }
    Ok((trip_id, route_id))
}

struct DecodedPosition {
    lat: f64,
    lon: f64,
    bearing: Option<f64>,
    speed_mps: Option<f64>,
}

struct DecodedStopTimeUpdate {
    stop_id: Option<String>,
    arrival_delay_secs: Option<i64>,
    arrival_time: Option<i64>,
}

fn decode_vehicle(bytes: &[u8], entity_id: &str) -> Result<Option<GtfsRtVehicle>, CadMobError> {
    let mut cursor = Cursor::new(bytes);
    let mut trip_id = None;
    let mut route_id = None;
    let mut vehicle_id = None;
    let mut label = None;
    let mut position: Option<DecodedPosition> = None;
    let mut timestamp = None;

    while !cursor.is_eof() {
        let (field_num, wire_type) = cursor.read_tag()?;
        match (field_num, wire_type) {
            (1, 2) => {
                let (t, r) = decode_trip_descriptor(cursor.read_bytes()?)?;
                trip_id = t;
                route_id = r;
            }
            (2, 2) => {
                position = decode_position(cursor.read_bytes()?)?;
            }
            (5, 0) => {
                timestamp = Some(cursor.read_varint()?);
            }
            (8, 2) => {
                let (vid, lbl) = decode_vehicle_descriptor(cursor.read_bytes()?)?;
                vehicle_id = vid;
                label = lbl;
            }
            (_, wt) => cursor.skip_field(wt, 2)?,
        }
    }

    let Some(pos) = position else {
        return Ok(None);
    };
    if !pos.lat.is_finite()
        || !pos.lon.is_finite()
        || !(-90.0..=90.0).contains(&pos.lat)
        || !(-180.0..=180.0).contains(&pos.lon)
    {
        return Ok(None);
    }

    Ok(Some(GtfsRtVehicle {
        entity_id: entity_id.to_string(),
        vehicle_id,
        label,
        trip_id,
        route_id,
        latitude: pos.lat,
        longitude: pos.lon,
        bearing: pos.bearing,
        speed_mps: pos.speed_mps,
        timestamp,
    }))
}

fn decode_vehicle_descriptor(
    bytes: &[u8],
) -> Result<(Option<String>, Option<String>), CadMobError> {
    let mut cursor = Cursor::new(bytes);
    let mut id = None;
    let mut label = None;
    while !cursor.is_eof() {
        let (field_num, wire_type) = cursor.read_tag()?;
        match (field_num, wire_type) {
            (1, 2) => id = Some(cursor.read_string()?),
            (2, 2) => label = Some(cursor.read_string()?),
            (_, wt) => cursor.skip_field(wt, 3)?,
        }
    }
    Ok((id, label))
}

fn decode_position(bytes: &[u8]) -> Result<Option<DecodedPosition>, CadMobError> {
    let mut cursor = Cursor::new(bytes);
    let mut lat: Option<f64> = None;
    let mut lon: Option<f64> = None;
    let mut bearing: Option<f64> = None;
    let mut speed_mps: Option<f64> = None;

    while !cursor.is_eof() {
        let (field_num, wire_type) = cursor.read_tag()?;
        match (field_num, wire_type) {
            (1, 5) => lat = Some(f64::from(cursor.read_f32()?)),
            (2, 5) => lon = Some(f64::from(cursor.read_f32()?)),
            (3, 5) => bearing = Some(f64::from(cursor.read_f32()?)),
            (5, 5) => speed_mps = Some(f64::from(cursor.read_f32()?)),
            (_, wt) => cursor.skip_field(wt, 3)?,
        }
    }

    Ok(match (lat, lon) {
        (Some(lat), Some(lon)) => Some(DecodedPosition {
            lat,
            lon,
            bearing,
            speed_mps,
        }),
        _ => None,
    })
}

fn decode_trip_update(
    bytes: &[u8],
    entity_id: &str,
) -> Result<Option<GtfsRtTripUpdate>, CadMobError> {
    let mut cursor = Cursor::new(bytes);
    let mut trip_id = None;
    let mut route_id = None;
    let mut first_stop: Option<DecodedStopTimeUpdate> = None;

    while !cursor.is_eof() {
        let (field_num, wire_type) = cursor.read_tag()?;
        match (field_num, wire_type) {
            (1, 2) => {
                let (t, r) = decode_trip_descriptor(cursor.read_bytes()?)?;
                trip_id = t;
                route_id = r;
            }
            (2, 2) => {
                let raw = cursor.read_bytes()?;
                if first_stop.is_none() {
                    first_stop = Some(decode_stop_time_update(raw)?);
                }
            }
            (_, wt) => cursor.skip_field(wt, 2)?,
        }
    }

    let stop = first_stop.unwrap_or(DecodedStopTimeUpdate {
        stop_id: None,
        arrival_delay_secs: None,
        arrival_time: None,
    });
    Ok(Some(GtfsRtTripUpdate {
        entity_id: entity_id.to_string(),
        trip_id,
        route_id,
        stop_id: stop.stop_id,
        arrival_delay_secs: stop.arrival_delay_secs,
        arrival_time: stop.arrival_time,
    }))
}

fn decode_stop_time_update(bytes: &[u8]) -> Result<DecodedStopTimeUpdate, CadMobError> {
    let mut cursor = Cursor::new(bytes);
    let mut stop_id = None;
    let mut arrival_delay: Option<i64> = None;
    let mut arrival_time: Option<i64> = None;
    let mut departure_delay: Option<i64> = None;
    let mut departure_time: Option<i64> = None;

    while !cursor.is_eof() {
        let (field_num, wire_type) = cursor.read_tag()?;
        match (field_num, wire_type) {
            (2, 2) => {
                let (d, t) = decode_stop_time_event(cursor.read_bytes()?)?;
                arrival_delay = d.or(arrival_delay);
                arrival_time = t.or(arrival_time);
            }
            (3, 2) => {
                let (d, t) = decode_stop_time_event(cursor.read_bytes()?)?;
                departure_delay = d.or(departure_delay);
                departure_time = t.or(departure_time);
            }
            (4, 2) => stop_id = Some(cursor.read_string()?),
            (_, wt) => cursor.skip_field(wt, 3)?,
        }
    }

    Ok(DecodedStopTimeUpdate {
        stop_id,
        arrival_delay_secs: arrival_delay.or(departure_delay),
        arrival_time: arrival_time.or(departure_time),
    })
}

fn decode_stop_time_event(bytes: &[u8]) -> Result<(Option<i64>, Option<i64>), CadMobError> {
    let mut cursor = Cursor::new(bytes);
    let mut delay = None;
    let mut time = None;
    while !cursor.is_eof() {
        let (field_num, wire_type) = cursor.read_tag()?;
        match (field_num, wire_type) {
            (1, 0) => delay = Some(cursor.read_varint()? as i32 as i64),
            (2, 0) => time = Some(cursor.read_varint()? as i64),
            (_, wt) => cursor.skip_field(wt, 4)?,
        }
    }
    Ok((delay, time))
}

struct Cursor<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    fn is_eof(&self) -> bool {
        self.pos >= self.bytes.len()
    }

    fn read_varint(&mut self) -> Result<u64, CadMobError> {
        let mut result: u64 = 0;
        let mut shift: u32 = 0;
        for idx in 0..10 {
            if self.pos >= self.bytes.len() {
                return Err(CadMobError::InvalidConfig(
                    "unexpected EOF while reading protobuf varint".to_string(),
                ));
            }
            let byte = self.bytes[self.pos];
            self.pos += 1;
            if idx == 9 && (byte & 0x80 != 0 || (byte & 0x7f) > 1) {
                return Err(CadMobError::InvalidConfig(
                    "protobuf varint overflows u64".to_string(),
                ));
            }
            result |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                return Ok(result);
            }
            shift += 7;
        }
        Err(CadMobError::InvalidConfig(
            "malformed protobuf varint exceeds 10 bytes".to_string(),
        ))
    }

    fn read_tag(&mut self) -> Result<(u32, u8), CadMobError> {
        let tag = self.read_varint()?;
        let field_num = u32::try_from(tag >> 3)
            .map_err(|_| CadMobError::InvalidConfig("invalid protobuf field number".to_string()))?;
        if field_num == 0 {
            return Err(CadMobError::InvalidConfig(
                "protobuf field number 0 is invalid".to_string(),
            ));
        }
        let wire_type = (tag & 0x07) as u8;
        Ok((field_num, wire_type))
    }

    fn read_bytes(&mut self) -> Result<&'a [u8], CadMobError> {
        let len = usize::try_from(self.read_varint()?).map_err(|_| {
            CadMobError::InvalidConfig("protobuf length exceeds platform usize".to_string())
        })?;
        let end = self
            .pos
            .checked_add(len)
            .ok_or_else(|| CadMobError::InvalidConfig("protobuf length overflow".to_string()))?;
        if end > self.bytes.len() {
            return Err(CadMobError::InvalidConfig(
                "protobuf length-delimited field truncated".to_string(),
            ));
        }
        let slice = &self.bytes[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn read_string(&mut self) -> Result<String, CadMobError> {
        let slice = self.read_bytes()?;
        Ok(String::from_utf8_lossy(slice).into_owned())
    }

    fn read_f32(&mut self) -> Result<f32, CadMobError> {
        let end = self
            .pos
            .checked_add(4)
            .ok_or_else(|| CadMobError::InvalidConfig("protobuf fixed32 overflow".to_string()))?;
        if end > self.bytes.len() {
            return Err(CadMobError::InvalidConfig(
                "protobuf fixed32 truncated".to_string(),
            ));
        }
        let arr: [u8; 4] = self.bytes[self.pos..end].try_into().map_err(|_| {
            CadMobError::InvalidConfig("fixed32 slice conversion failed".to_string())
        })?;
        self.pos = end;
        Ok(f32::from_le_bytes(arr))
    }

    fn skip_field(&mut self, wire_type: u8, depth: usize) -> Result<(), CadMobError> {
        if depth > MAX_NESTING_DEPTH {
            return Err(CadMobError::InvalidConfig(
                "protobuf nesting depth limit exceeded".to_string(),
            ));
        }
        match wire_type {
            0 => {
                self.read_varint()?;
                Ok(())
            }
            1 => {
                let end = self.pos.checked_add(8).ok_or_else(|| {
                    CadMobError::InvalidConfig("protobuf fixed64 overflow".to_string())
                })?;
                if end > self.bytes.len() {
                    return Err(CadMobError::InvalidConfig(
                        "protobuf fixed64 truncated".to_string(),
                    ));
                }
                self.pos = end;
                Ok(())
            }
            2 => {
                self.read_bytes()?;
                Ok(())
            }
            5 => {
                self.read_f32()?;
                Ok(())
            }
            other => Err(CadMobError::InvalidConfig(format!(
                "unsupported protobuf wire type {other}"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_varint(mut v: u64, out: &mut Vec<u8>) {
        loop {
            let mut b = (v & 0x7f) as u8;
            v >>= 7;
            if v != 0 {
                b |= 0x80;
            }
            out.push(b);
            if v == 0 {
                break;
            }
        }
    }

    fn encode_len_field(field_num: u32, payload: &[u8], out: &mut Vec<u8>) {
        encode_varint(u64::from(field_num) << 3 | 2, out);
        encode_varint(payload.len() as u64, out);
        out.extend_from_slice(payload);
    }

    #[test]
    fn decodes_valid_gtfs_rt_feed_message() {
        // Header: version="2.0", timestamp=1735000000
        let mut header = Vec::new();
        encode_len_field(1, b"2.0", &mut header);
        encode_varint(3 << 3, &mut header);
        encode_varint(1_735_000_000, &mut header);

        // Position: lat=42.3554, lon=-71.0605
        let mut pos = Vec::new();
        encode_varint((1 << 3) | 5, &mut pos);
        pos.extend_from_slice(&42.3554_f32.to_le_bytes());
        encode_varint((2 << 3) | 5, &mut pos);
        pos.extend_from_slice(&(-71.0605_f32).to_le_bytes());

        // Trip descriptor: trip_id="RED-1", route_id="Red"
        let mut trip = Vec::new();
        encode_len_field(1, b"RED-1", &mut trip);
        encode_len_field(5, b"Red", &mut trip);

        // Vehicle descriptor: id="V-1804", label="1804"
        let mut vdesc = Vec::new();
        encode_len_field(1, b"V-1804", &mut vdesc);
        encode_len_field(2, b"1804", &mut vdesc);

        // VehiclePosition
        let mut vp = Vec::new();
        encode_len_field(1, &trip, &mut vp);
        encode_len_field(2, &pos, &mut vp);
        encode_varint(5 << 3, &mut vp);
        encode_varint(1_735_000_010, &mut vp);
        encode_len_field(8, &vdesc, &mut vp);

        // FeedEntity
        let mut entity = Vec::new();
        encode_len_field(1, b"ent-1", &mut entity);
        encode_len_field(4, &vp, &mut entity);

        // FeedMessage
        let mut msg = Vec::new();
        encode_len_field(1, &header, &mut msg);
        encode_len_field(2, &entity, &mut msg);

        let decoded = decode_gtfs_rt_feed(&msg).expect("should decode protobuf");
        assert_eq!(decoded.version.as_deref(), Some("2.0"));
        assert_eq!(decoded.timestamp, Some(1_735_000_000));
        assert_eq!(decoded.vehicles.len(), 1);
        assert_eq!(decoded.vehicles[0].route_id.as_deref(), Some("Red"));
        assert_eq!(decoded.vehicles[0].vehicle_id.as_deref(), Some("V-1804"));
        assert!((decoded.vehicles[0].latitude - 42.3554).abs() < 1e-4);
        assert!((decoded.vehicles[0].longitude - (-71.0605)).abs() < 1e-4);
    }

    #[test]
    fn rejects_truncated_protobuf_without_panicking() {
        let truncated = [0x0a, 0x50, 0x01, 0x02];
        assert!(decode_gtfs_rt_feed(&truncated).is_err());
    }

    #[test]
    fn rejects_missing_header_and_overflowing_ten_byte_varint() {
        // Non-feed unknown field 15 varint 1 -> missing required FeedHeader
        let non_feed = [(15u8 << 3), 1u8];
        assert!(decode_gtfs_rt_feed(&non_feed).is_err());

        // Overflowing 10-byte varint: tenth byte payload = 2 (> 1)
        let overflow = [0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02];
        let mut cursor = Cursor::new(&overflow);
        assert!(cursor.read_varint().is_err());

        // Valid u64::MAX 10-byte varint must succeed
        let max_u64 = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01];
        let mut cursor_max = Cursor::new(&max_u64);
        assert_eq!(cursor_max.read_varint().expect("u64::MAX"), u64::MAX);
    }

    #[test]
    fn prefers_arrival_over_departure_regardless_of_field_order() {
        let mut dep_ev = Vec::new();
        encode_varint(1 << 3, &mut dep_ev);
        encode_varint(300, &mut dep_ev);
        let mut arr_ev = Vec::new();
        encode_varint(1 << 3, &mut arr_ev);
        encode_varint(60, &mut arr_ev);

        // Departure (field 3) encoded BEFORE arrival (field 2)
        let mut stu = Vec::new();
        encode_len_field(3, &dep_ev, &mut stu);
        encode_len_field(2, &arr_ev, &mut stu);
        let decoded = decode_stop_time_update(&stu).expect("decode stu");
        assert_eq!(decoded.arrival_delay_secs, Some(60));
    }
}
