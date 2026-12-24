import {
  type AnalysisConfig,
  type AnalysisReport,
  type ClosureImpactReport,
  type ClosureZone,
  type DatasetFormat,
  DEFAULT_ANALYSIS_CONFIG,
  type EngineInfo,
  type GtfsRtFeed,
  type TimedResult,
} from "./types";

interface CadMobWasmExports {
  memory: WebAssembly.Memory;
  cad_mob_alloc: (len: number) => number;
  cad_mob_dealloc: (ptr: number, len: number) => void;
  cad_mob_result_len: () => number;
  cad_mob_version: () => number;
  cad_mob_analyze: (ptr: number, len: number) => number;
  cad_mob_simulate_closure: (ptr: number, len: number) => number;
  cad_mob_decode_gtfs_rt: (ptr: number, len: number) => number;
}

type WasmEnvelope<T> = { ok: true; data: T } | { ok: false; error: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let instancePromise: Promise<CadMobWasmExports> | null = null;

function isCadMobExports(exports: WebAssembly.Exports): exports is WebAssembly.Exports & CadMobWasmExports {
  return (
    exports.memory instanceof WebAssembly.Memory &&
    typeof exports.cad_mob_alloc === "function" &&
    typeof exports.cad_mob_dealloc === "function" &&
    typeof exports.cad_mob_result_len === "function" &&
    typeof exports.cad_mob_version === "function" &&
    typeof exports.cad_mob_analyze === "function" &&
    typeof exports.cad_mob_simulate_closure === "function" &&
    typeof exports.cad_mob_decode_gtfs_rt === "function"
  );
}

/**
 * Instantiates the Rust `cad-mob-wasm` binary from either raw bytes (Node/Vitest)
 * or `/wasm/cad_mob_wasm.wasm` (browser). Cached as a singleton in the browser.
 */
export async function loadCadMobWasm(
  wasmBytes?: ArrayBuffer | Uint8Array,
): Promise<CadMobWasmExports> {
  if (wasmBytes) {
    const buf =
      wasmBytes instanceof Uint8Array
        ? (wasmBytes.buffer.slice(
            wasmBytes.byteOffset,
            wasmBytes.byteOffset + wasmBytes.byteLength,
          ) as ArrayBuffer)
        : wasmBytes;
    const { instance } = await WebAssembly.instantiate(buf, {});
    if (!isCadMobExports(instance.exports)) {
      throw new Error("cad_mob_wasm.wasm is missing required exports");
    }
    return instance.exports;
  }

  if (!instancePromise) {
    instancePromise = (async () => {
      const response = await fetch("/wasm/cad_mob_wasm.wasm");
      if (!response.ok) {
        throw new Error(`Failed to fetch WASM binary: HTTP ${response.status}`);
      }
      const bytes = await response.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, {});
      if (!isCadMobExports(instance.exports)) {
        throw new Error("cad_mob_wasm.wasm is missing required exports");
      }
      return instance.exports;
    })().catch((err) => {
      instancePromise = null;
      throw err;
    });
  }

  return instancePromise;
}

function readAndFreeResponse<T>(wasm: CadMobWasmExports, outPtr: number): T {
  const outLen = wasm.cad_mob_result_len();
  try {
    const view = new Uint8Array(wasm.memory.buffer, outPtr, outLen);
    const jsonText = decoder.decode(view);
    const envelope = JSON.parse(jsonText) as WasmEnvelope<T>;
    if (!envelope.ok) {
      throw new Error(envelope.error);
    }
    return envelope.data;
  } finally {
    wasm.cad_mob_dealloc(outPtr, outLen);
  }
}

function invokeWithJson<T>(
  wasm: CadMobWasmExports,
  fn: (ptr: number, len: number) => number,
  payload: unknown,
): TimedResult<T> {
  const bytes = encoder.encode(JSON.stringify(payload));
  const inPtr = wasm.cad_mob_alloc(bytes.length);
  const start = performance.now();
  try {
    new Uint8Array(wasm.memory.buffer, inPtr, bytes.length).set(bytes);
    const outPtr = fn(inPtr, bytes.length);
    const data = readAndFreeResponse<T>(wasm, outPtr);
    const elapsedMs = Math.round((performance.now() - start) * 100) / 100;
    return { data, elapsedMs };
  } finally {
    wasm.cad_mob_dealloc(inPtr, bytes.length);
  }
}

export async function getEngineInfo(wasmBytes?: ArrayBuffer | Uint8Array): Promise<EngineInfo> {
  const wasm = await loadCadMobWasm(wasmBytes);
  const outPtr = wasm.cad_mob_version();
  return readAndFreeResponse<EngineInfo>(wasm, outPtr);
}

export async function analyzeTrajectoriesWasm(
  input: string,
  options?: {
    format?: DatasetFormat;
    config?: Partial<AnalysisConfig>;
    wasmBytes?: ArrayBuffer | Uint8Array;
  },
): Promise<TimedResult<AnalysisReport>> {
  const wasm = await loadCadMobWasm(options?.wasmBytes);
  const config: AnalysisConfig = {
    ...DEFAULT_ANALYSIS_CONFIG,
    ...options?.config,
  };
  return invokeWithJson<AnalysisReport>(wasm, wasm.cad_mob_analyze, {
    input,
    format: options?.format ?? "auto",
    config,
  });
}

export async function simulateZoneClosureWasm(
  input: string,
  zone: ClosureZone,
  options?: {
    format?: DatasetFormat;
    config?: Partial<AnalysisConfig>;
    wasmBytes?: ArrayBuffer | Uint8Array;
  },
): Promise<TimedResult<ClosureImpactReport>> {
  const wasm = await loadCadMobWasm(options?.wasmBytes);
  const config: AnalysisConfig = {
    ...DEFAULT_ANALYSIS_CONFIG,
    ...options?.config,
  };
  return invokeWithJson<ClosureImpactReport>(wasm, wasm.cad_mob_simulate_closure, {
    input,
    format: options?.format ?? "auto",
    config,
    zone,
  });
}

export async function decodeGtfsRtWasm(
  protobufBytes: Uint8Array,
  wasmBytes?: ArrayBuffer | Uint8Array,
): Promise<TimedResult<GtfsRtFeed>> {
  const wasm = await loadCadMobWasm(wasmBytes);
  const inPtr = wasm.cad_mob_alloc(protobufBytes.length);
  const start = performance.now();
  try {
    new Uint8Array(wasm.memory.buffer, inPtr, protobufBytes.length).set(protobufBytes);
    const outPtr = wasm.cad_mob_decode_gtfs_rt(inPtr, protobufBytes.length);
    const data = readAndFreeResponse<GtfsRtFeed>(wasm, outPtr);
    const elapsedMs = Math.round((performance.now() - start) * 100) / 100;
    return { data, elapsedMs };
  } finally {
    wasm.cad_mob_dealloc(inPtr, protobufBytes.length);
  }
}
