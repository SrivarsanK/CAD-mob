#![deny(clippy::all)]
#![deny(unsafe_op_in_unsafe_fn)]

use std::cell::Cell;

use cad_mob_core::{
    AnalysisConfig, ClosureZone, DatasetFormat, analyze_dataset, decode_gtfs_rt_feed,
    simulate_zone_closure,
};
use serde::{Deserialize, Serialize};

thread_local! {
    static LAST_RESULT_LEN: Cell<usize> = const { Cell::new(0) };
}

#[derive(Debug, Deserialize)]
struct AnalyzeRequest {
    input: String,
    #[serde(default)]
    format: DatasetFormat,
    #[serde(default)]
    config: AnalysisConfig,
}

#[derive(Debug, Deserialize)]
struct ClosureRequest {
    input: String,
    #[serde(default)]
    format: DatasetFormat,
    #[serde(default)]
    config: AnalysisConfig,
    zone: ClosureZone,
}

#[derive(Debug, Serialize)]
struct EngineInfo {
    name: &'static str,
    version: &'static str,
    core_unsafe_code: &'static str,
    target: &'static str,
}

#[derive(Debug, Serialize)]
struct OkEnvelope<T: Serialize> {
    ok: bool,
    data: T,
}

#[derive(Debug, Serialize)]
struct ErrEnvelope {
    ok: bool,
    error: String,
}

fn ok_json<T: Serialize>(data: T) -> Vec<u8> {
    serde_json::to_vec(&OkEnvelope { ok: true, data }).unwrap_or_else(|e| {
        format!(r#"{{"ok":false,"error":"serialization error: {e}"}}"#).into_bytes()
    })
}

fn err_json(msg: impl Into<String>) -> Vec<u8> {
    serde_json::to_vec(&ErrEnvelope {
        ok: false,
        error: msg.into(),
    })
    .unwrap_or_else(|_| br#"{"ok":false,"error":"serialization error"}"#.to_vec())
}

pub fn handle_analyze_json(payload: &[u8]) -> Vec<u8> {
    let req: AnalyzeRequest = match serde_json::from_slice(payload) {
        Ok(r) => r,
        Err(e) => return err_json(format!("invalid analyze request JSON: {e}")),
    };
    match analyze_dataset(&req.input, req.format, &req.config) {
        Ok(report) => ok_json(report),
        Err(e) => err_json(e.to_string()),
    }
}

pub fn handle_closure_json(payload: &[u8]) -> Vec<u8> {
    let req: ClosureRequest = match serde_json::from_slice(payload) {
        Ok(r) => r,
        Err(e) => return err_json(format!("invalid closure request JSON: {e}")),
    };
    match simulate_zone_closure(&req.input, req.format, &req.config, &req.zone) {
        Ok(report) => ok_json(report),
        Err(e) => err_json(e.to_string()),
    }
}

pub fn handle_gtfs_rt_pb(payload: &[u8]) -> Vec<u8> {
    match decode_gtfs_rt_feed(payload) {
        Ok(feed) => ok_json(feed),
        Err(e) => err_json(e.to_string()),
    }
}

pub fn handle_version_json() -> Vec<u8> {
    ok_json(EngineInfo {
        name: "cad-mob-core",
        version: env!("CARGO_PKG_VERSION"),
        core_unsafe_code: "forbidden",
        target: if cfg!(target_arch = "wasm32") {
            "wasm32-unknown-unknown"
        } else {
            "native"
        },
    })
}

fn export_bytes(bytes: Vec<u8>) -> *mut u8 {
    let boxed: Box<[u8]> = bytes.into_boxed_slice();
    let len = boxed.len();
    LAST_RESULT_LEN.with(|cell| cell.set(len));
    Box::into_raw(boxed) as *mut u8
}

/// Allocates a zero-initialized byte buffer in WASM linear memory for host writes.
#[unsafe(no_mangle)]
pub extern "C" fn cad_mob_alloc(len: usize) -> *mut u8 {
    let boxed: Box<[u8]> = vec![0u8; len].into_boxed_slice();
    Box::into_raw(boxed) as *mut u8
}

/// Frees a buffer previously returned by `cad_mob_alloc` or any `cad_mob_*` call.
///
/// # Safety
/// `ptr` must have been allocated by `cad_mob_alloc` or returned from a `cad_mob_*` export
/// with exact byte length `len`, and must not be freed more than once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cad_mob_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    // SAFETY: Caller guarantees `(ptr, len)` came from `Box::<[u8]>::into_raw` with matching length.
    let slice_ptr = std::ptr::slice_from_raw_parts_mut(ptr, len);
    drop(unsafe { Box::from_raw(slice_ptr) });
}

/// Returns the byte length of the JSON buffer returned by the most recent export call.
#[unsafe(no_mangle)]
pub extern "C" fn cad_mob_result_len() -> usize {
    LAST_RESULT_LEN.with(Cell::get)
}

/// Returns engine version and target metadata as a JSON envelope.
#[unsafe(no_mangle)]
pub extern "C" fn cad_mob_version() -> *mut u8 {
    export_bytes(handle_version_json())
}

/// Parses, cleans, and analyzes a mobility dataset in a single batched buffer call.
///
/// # Safety
/// `ptr` must point to `len` valid readable bytes inside linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cad_mob_analyze(ptr: *const u8, len: usize) -> *mut u8 {
    if ptr.is_null() || len == 0 {
        return export_bytes(err_json("empty request buffer"));
    }
    // SAFETY: Caller guarantees `ptr` is valid for `len` bytes for the duration of this call.
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    export_bytes(handle_analyze_json(slice))
}

/// Runs deterministic zone-closure and detour impact simulation on a dataset payload.
///
/// # Safety
/// `ptr` must point to `len` valid readable bytes inside linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cad_mob_simulate_closure(ptr: *const u8, len: usize) -> *mut u8 {
    if ptr.is_null() || len == 0 {
        return export_bytes(err_json("empty request buffer"));
    }
    // SAFETY: Caller guarantees `ptr` is valid for `len` bytes for the duration of this call.
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    export_bytes(handle_closure_json(slice))
}

/// Decodes a binary GTFS-Realtime protobuf feed directly in Rust WASM.
///
/// # Safety
/// `ptr` must point to `len` valid readable bytes inside linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cad_mob_decode_gtfs_rt(ptr: *const u8, len: usize) -> *mut u8 {
    if ptr.is_null() || len == 0 {
        return export_bytes(err_json("empty protobuf payload"));
    }
    // SAFETY: Caller guarantees `ptr` is valid for `len` bytes for the duration of this call.
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    export_bytes(handle_gtfs_rt_pb(slice))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wasm_handlers_roundtrip_json_envelope() {
        let req = serde_json::json!({
            "input": "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nS1,41.14,-8.61,1\nS1,41.15,-8.62,2\n",
            "format": "auto"
        });
        let raw = handle_analyze_json(req.to_string().as_bytes());
        let parsed: serde_json::Value = serde_json::from_slice(&raw).expect("valid json");
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["data"]["detected_format"], "gtfs_shapes");
        assert_eq!(parsed["data"]["cleaning"]["valid_trips"], 1);
    }

    #[test]
    fn wasm_handler_returns_structured_error_without_panicking() {
        let raw = handle_analyze_json(b"{not-valid-json");
        let parsed: serde_json::Value = serde_json::from_slice(&raw).expect("valid json");
        assert_eq!(parsed["ok"], false);
        assert!(
            parsed["error"]
                .as_str()
                .unwrap_or("")
                .contains("invalid analyze request")
        );
    }
}
