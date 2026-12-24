import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { OFFLINE_GTFS_RT_SNAPSHOT, PUBLIC_GTFS_RT_PRESETS } from "@/lib/transit/feeds";
import {
  fetchPinnedPublicHttps,
  PayloadTooLargeError,
  SsrfBlockedError,
  validatePublicFeedUrl,
} from "@/lib/transit/ssrf";
import { decodeGtfsRtWasm } from "@/lib/wasm/client";

const MAX_FEED_BYTES = 5 * 1024 * 1024; // 5 MiB safety cap
const FETCH_TIMEOUT_MS = 8_000;

const QuerySchema = z.object({
  preset: z.string().trim().min(1).max(64).optional(),
  url: z.string().trim().min(1).max(512).optional(),
});

let cachedWasmBytes: Uint8Array | null = null;

async function getServerWasmBytes(): Promise<Uint8Array> {
  if (!cachedWasmBytes) {
    const wasmPath = resolve(process.cwd(), "public/wasm/cad_mob_wasm.wasm");
    const buf = await readFile(wasmPath);
    cachedWasmBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return cachedWasmBytes;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const parsedQuery = QuerySchema.safeParse({
    preset: searchParams.get("preset") ?? undefined,
    url: searchParams.get("url") ?? undefined,
  });
  if (!parsedQuery.success) {
    return NextResponse.json(
      { status: "error", error: "Invalid query parameters." },
      { status: 400 },
    );
  }
  const { preset: presetId, url: customUrl } = parsedQuery.data;

  let targetUrl: URL;
  let sourceName: string;
  const isCustom = Boolean(customUrl);

  if (customUrl) {
    const validation = validatePublicFeedUrl(customUrl);
    if (!validation.ok) {
      return NextResponse.json(
        { status: "error", error: validation.reason },
        { status: 400 },
      );
    }
    targetUrl = validation.url;
    sourceName = validation.url.hostname;
  } else {
    const preset =
      PUBLIC_GTFS_RT_PRESETS.find((p) => p.id === presetId) ?? PUBLIC_GTFS_RT_PRESETS[0];
    targetUrl = new URL(preset.url);
    sourceName = preset.name;
  }

  try {
    const payload = await fetchPinnedPublicHttps(targetUrl, {
      maxBytes: MAX_FEED_BYTES,
      timeoutMs: FETCH_TIMEOUT_MS,
      signal: request.signal,
    });

    const wasmBytes = await getServerWasmBytes();
    const { data: feed, elapsedMs } = await decodeGtfsRtWasm(payload, wasmBytes);

    return NextResponse.json({
      status: "live",
      source: sourceName,
      feedUrl: targetUrl.toString(),
      decodeMs: elapsedMs,
      bytes: payload.byteLength,
      fetchedAt: new Date().toISOString(),
      data: {
        version: feed.version,
        timestamp: feed.timestamp,
        vehicleCount: feed.vehicles.length,
        tripUpdateCount: feed.trip_updates.length,
        vehicles: feed.vehicles.slice(0, 250),
        tripUpdates: feed.trip_updates.slice(0, 100),
      },
    });
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      return NextResponse.json(
        { status: "error", error: err.message },
        { status: 400 },
      );
    }
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        { status: "error", error: err.message },
        { status: 413 },
      );
    }
    if (isCustom) {
      return NextResponse.json(
        {
          status: "error",
          error: "Could not fetch or decode a valid GTFS-Realtime protobuf from that HTTPS URL.",
        },
        { status: 502 },
      );
    }

    return NextResponse.json({
      status: "offline_snapshot",
      source: `${sourceName} (Offline Sample Snapshot)`,
      feedUrl: targetUrl.toString(),
      decodeMs: 0,
      bytes: 0,
      fetchedAt: new Date().toISOString(),
      notice:
        "Upstream live GTFS-RT endpoint was unreachable from this runtime; displaying a clearly labeled offline sample snapshot.",
      data: {
        version: OFFLINE_GTFS_RT_SNAPSHOT.version,
        timestamp: OFFLINE_GTFS_RT_SNAPSHOT.timestamp,
        vehicleCount: OFFLINE_GTFS_RT_SNAPSHOT.vehicles.length,
        tripUpdateCount: OFFLINE_GTFS_RT_SNAPSHOT.trip_updates.length,
        vehicles: OFFLINE_GTFS_RT_SNAPSHOT.vehicles,
        tripUpdates: OFFLINE_GTFS_RT_SNAPSHOT.trip_updates,
      },
    });
  }
}
