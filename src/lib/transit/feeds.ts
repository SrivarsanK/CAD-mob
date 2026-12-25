import type { GtfsRtFeed } from "@/lib/wasm/types";

export interface PublicGtfsRtPreset {
  id: string;
  name: string;
  agency: string;
  city: string;
  url: string;
  kind: "vehicles" | "trip_updates" | "combined";
}

export const PUBLIC_GTFS_RT_PRESETS: readonly PublicGtfsRtPreset[] = [
  {
    id: "mbta-vehicles",
    name: "MBTA Vehicle Positions",
    agency: "MBTA",
    city: "Boston, MA",
    url: "https://cdn.mbta.com/realtime/VehiclePositions.pb",
    kind: "vehicles",
  },
  {
    id: "mbta-trips",
    name: "MBTA Trip Updates",
    agency: "MBTA",
    city: "Boston, MA",
    url: "https://cdn.mbta.com/realtime/TripUpdates.pb",
    kind: "trip_updates",
  },
  {
    id: "mta-ace",
    name: "NYC MTA A/C/E Feed",
    agency: "NYC MTA",
    city: "New York, NY",
    url: "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-ace",
    kind: "combined",
  },
] as const;

export function isCustomFeedAuthorized(
  authorizedUrl: string | null,
  targetUrl: string,
): boolean {
  const normalizedTarget = targetUrl.trim();
  return Boolean(normalizedTarget) && authorizedUrl === normalizedTarget;
}

/**
 * Explicit offline sample snapshot returned ONLY when an upstream feed cannot be reached.
 * The API marks this with `status: "offline_snapshot"` so the UI never disguises it as live data.
 */
export const OFFLINE_GTFS_RT_SNAPSHOT: GtfsRtFeed = {
  version: "2.0",
  timestamp: 1735034400,
  vehicles: [
    {
      entity_id: "sample-red-1804",
      vehicle_id: "R-1804",
      label: "Red Line 1804",
      trip_id: "SAMPLE_RED_SB_01",
      route_id: "Red",
      latitude: 42.3625,
      longitude: -71.0861,
      bearing: 122,
      speed_mps: 11.4,
      timestamp: 1735034392,
    },
    {
      entity_id: "sample-green-3812",
      vehicle_id: "G-3812",
      label: "Green-C 3812",
      trip_id: "SAMPLE_GREEN_EB_02",
      route_id: "Green-C",
      latitude: 42.3519,
      longitude: -71.0708,
      bearing: 64,
      speed_mps: 8.2,
      timestamp: 1735034395,
    },
    {
      entity_id: "sample-orange-1420",
      vehicle_id: "O-1420",
      label: "Orange 1420",
      trip_id: "SAMPLE_ORANGE_NB_03",
      route_id: "Orange",
      latitude: 42.3555,
      longitude: -71.0603,
      bearing: 14,
      speed_mps: 9.8,
      timestamp: 1735034398,
    },
    {
      entity_id: "sample-bus1-0911",
      vehicle_id: "B-0911",
      label: "Route 1 Bus",
      trip_id: "SAMPLE_BUS1_NB_04",
      route_id: "1",
      latitude: 42.3588,
      longitude: -71.0933,
      bearing: 318,
      speed_mps: 6.1,
      timestamp: 1735034399,
    },
  ],
  trip_updates: [
    {
      entity_id: "sample-tu-1",
      trip_id: "SAMPLE_RED_SB_01",
      route_id: "Red",
      stop_id: "place-pktrm",
      arrival_delay_secs: 45,
      arrival_time: 1735034520,
    },
    {
      entity_id: "sample-tu-2",
      trip_id: "SAMPLE_GREEN_EB_02",
      route_id: "Green-C",
      stop_id: "place-gover",
      arrival_delay_secs: 135,
      arrival_time: 1735034610,
    },
    {
      entity_id: "sample-tu-3",
      trip_id: "SAMPLE_ORANGE_NB_03",
      route_id: "Orange",
      stop_id: "place-north",
      arrival_delay_secs: 0,
      arrival_time: 1735034580,
    },
  ],
};
