import type {
  AnalysisReport,
  ClosureImpactReport,
  GtfsRtVehicle,
} from "@/lib/wasm/types";

export type BoundsTuple = [[number, number], [number, number]];
export type DrawMode = "idle" | "bbox" | "polygon";

export interface IndexedTransitVehicle extends GtfsRtVehicle {
  selectionKey: string;
}

const MERCATOR_MAX_LAT = 85;

export function emptyFeatureCollection(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

/**
 * Validates geographic WGS84 coordinates (lon in [-180, 180], lat in [-90, 90]).
 * Web Mercator projection clamping (+/-85 deg) is handled separately when fitting bounds.
 */
export function isValidLngLat(lon: number, lat: number): boolean {
  return (
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lon >= -180 &&
    lon <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

export function clampMercatorLat(lat: number): number {
  return Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat));
}

export function normalizeBounds(
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
): BoundsTuple | null {
  if (!isValidLngLat(minLon, minLat) || !isValidLngLat(maxLon, maxLat)) {
    return null;
  }
  const orderedMinLon = Math.min(minLon, maxLon);
  const orderedMaxLon = Math.max(minLon, maxLon);
  const clampedMinLat = clampMercatorLat(Math.min(minLat, maxLat));
  const clampedMaxLat = clampMercatorLat(Math.max(minLat, maxLat));

  const lonPad = orderedMaxLon - orderedMinLon < 1e-4 ? 0.006 : 0;
  const latPad = clampedMaxLat - clampedMinLat < 1e-4 ? 0.006 : 0;
  return [
    [
      Math.max(-180, orderedMinLon - lonPad),
      Math.max(-MERCATOR_MAX_LAT, clampedMinLat - latPad),
    ],
    [
      Math.min(180, orderedMaxLon + lonPad),
      Math.min(MERCATOR_MAX_LAT, clampedMaxLat + latPad),
    ],
  ];
}

export function computeBoundsFromPoints(
  points: readonly [number, number][],
): BoundsTuple | null {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  for (const [lon, lat] of points) {
    if (!isValidLngLat(lon, lat)) continue;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  if (!Number.isFinite(minLon)) return null;
  return normalizeBounds(minLon, minLat, maxLon, maxLat);
}

export function computeReportBounds(report: AnalysisReport | null): BoundsTuple | null {
  if (!report) return null;
  const { min_lon, min_lat, max_lon, max_lat } = report.bounds;
  return normalizeBounds(min_lon, min_lat, max_lon, max_lat);
}

export function computeVehiclesBounds(vehicles: readonly GtfsRtVehicle[]): BoundsTuple | null {
  const valid: [number, number][] = [];
  for (const v of vehicles) {
    if (isValidLngLat(v.longitude, v.latitude)) {
      valid.push([v.longitude, v.latitude]);
    }
  }
  if (valid.length === 0) return null;

  // For larger fleets (e.g. coastal/regional transit with distant commuter-rail outliers),
  // apply a Tukey IQR fence so auto-fit frames the urban core cleanly while still rendering
  // every vehicle when the user pans or zooms out.
  if (valid.length >= 12) {
    const sortedLons = valid.map(([lon]) => lon).sort((a, b) => a - b);
    const sortedLats = valid.map(([, lat]) => lat).sort((a, b) => a - b);
    const q1Idx = Math.floor(valid.length * 0.25);
    const q3Idx = Math.floor(valid.length * 0.75);
    const lonQ1 = sortedLons[q1Idx];
    const lonQ3 = sortedLons[q3Idx];
    const latQ1 = sortedLats[q1Idx];
    const latQ3 = sortedLats[q3Idx];
    const lonIqr = Math.max(lonQ3 - lonQ1, 0.02);
    const latIqr = Math.max(latQ3 - latQ1, 0.02);

    const core = valid.filter(
      ([lon, lat]) =>
        lon >= lonQ1 - 2 * lonIqr &&
        lon <= lonQ3 + 2 * lonIqr &&
        lat >= latQ1 - 2 * latIqr &&
        lat <= latQ3 + 2 * latIqr,
    );
    if (core.length > 0) {
      return computeBoundsFromPoints(core);
    }
  }

  return computeBoundsFromPoints(valid);
}

export function boundsKey(bounds: BoundsTuple | null): string {
  if (!bounds) return "";
  return `${bounds[0][0].toFixed(5)},${bounds[0][1].toFixed(5)},${bounds[1][0].toFixed(5)},${bounds[1][1].toFixed(5)}`;
}

function wrapLon(lon: number): number {
  let wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (wrapped === -180 && lon > 0) wrapped = 180;
  return Number(wrapped.toFixed(6));
}

/**
 * Generates a smooth quadratic Bezier arc between two lon/lat centers using the shortest
 * wrapped longitude difference so bidirectional OD flows separate cleanly and antimeridian
 * crossings never generate out-of-range latitudes.
 */
export function buildCurvedArc(
  from: [number, number],
  to: [number, number],
  segments = 18,
  curvature = 0.2,
): [number, number][] {
  const [x1, rawY1] = from;
  const [x2, rawY2] = to;
  const y1 = clampMercatorLat(rawY1);
  const y2 = clampMercatorLat(rawY2);

  let dx = x2 - x1;
  if (dx > 180) dx -= 360;
  else if (dx < -180) dx += 360;

  const unwrappedX2 = x1 + dx;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);

  if (dist < 1e-6 || segments < 2) {
    return [
      [wrapLon(x1), y1],
      [wrapLon(x2), y2],
    ];
  }

  // Perpendicular control point shifted left of the directed vector so A->B and B->A separate naturally.
  const midX = (x1 + unwrappedX2) / 2;
  const midY = (y1 + y2) / 2;
  const offset = dist * curvature;
  const ctrlX = midX - (dy / dist) * offset;
  const ctrlY = clampMercatorLat(midY + (dx / dist) * offset);

  const coords: [number, number][] = [];
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const inv = 1 - t;
    const lng = inv * inv * x1 + 2 * inv * t * ctrlX + t * t * unwrappedX2;
    const lat = clampMercatorLat(inv * inv * y1 + 2 * inv * t * ctrlY + t * t * y2);
    coords.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
  }
  return coords;
}

/**
 * Splits an unwrapped polyline whenever it crosses +/-180 deg longitude so every emitted
 * segment stays strictly within [-180, 180] without drawing a cross-map horizontal line.
 */
export function splitArcAtAntimeridian(
  unwrappedCoords: readonly [number, number][],
): [number, number][][] {
  if (unwrappedCoords.length === 0) return [];
  const parts: [number, number][][] = [];
  let current: [number, number][] = [
    [wrapLon(unwrappedCoords[0][0]), unwrappedCoords[0][1]],
  ];

  for (let i = 1; i < unwrappedCoords.length; i += 1) {
    const [xA, yA] = unwrappedCoords[i - 1];
    const [xB, yB] = unwrappedCoords[i];
    const boundary =
      (xA <= 180 && xB > 180) || (xA > 180 && xB <= 180)
        ? 180
        : (xA >= -180 && xB < -180) || (xA < -180 && xB >= -180)
          ? -180
          : null;

    if (boundary !== null && Math.abs(xB - xA) > 1e-9) {
      const t = (boundary - xA) / (xB - xA);
      const crossLat = Number((yA + t * (yB - yA)).toFixed(6));
      const exitLon = xA > boundary || (xA === boundary && xB < boundary) ? -180 : 180;
      const enterLon = -exitLon;
      current.push([exitLon, crossLat]);
      parts.push(current);
      current = [
        [enterLon, crossLat],
        [wrapLon(xB), yB],
      ];
    } else {
      current.push([wrapLon(xB), yB]);
    }
  }

  parts.push(current);
  return parts;
}

export function buildHotspotsGeoJson(report: AnalysisReport | null): GeoJSON.FeatureCollection {
  if (!report) return emptyFeatureCollection();
  return {
    type: "FeatureCollection",
    features: report.hotspots.map((cell) => ({
      type: "Feature",
      properties: {
        cell_id: cell.cell_id,
        density_score: cell.density_score,
        point_count: cell.point_count,
        trip_count: cell.trip_count,
        stay_count: cell.stay_count,
      },
      geometry: {
        type: "Polygon",
        coordinates: [cell.boundary],
      },
    })),
  };
}

export function buildCorridorsGeoJson(report: AnalysisReport | null): GeoJSON.FeatureCollection {
  if (!report) return emptyFeatureCollection();
  const maxTrav = Math.max(...report.corridors.map((c) => c.traversals), 1);
  return {
    type: "FeatureCollection",
    features: report.corridors.map((c) => {
      const parts = splitArcAtAntimeridian(buildCurvedArc(c.from_center, c.to_center));
      const geometry: GeoJSON.LineString | GeoJSON.MultiLineString =
        parts.length === 1
          ? { type: "LineString", coordinates: parts[0] }
          : { type: "MultiLineString", coordinates: parts };

      return {
        type: "Feature",
        properties: {
          from_cell: c.from_cell,
          to_cell: c.to_cell,
          traversals: c.traversals,
          unique_trips: c.unique_trips,
          mean_speed_kmh: c.mean_speed_kmh ?? null,
          weight: Number(Math.max(1.8, (c.traversals / maxTrav) * 5.6).toFixed(2)),
        },
        geometry,
      };
    }),
  };
}

export function buildTripsGeoJson(
  report: AnalysisReport | null,
  closureImpact: ClosureImpactReport | null,
): GeoJSON.FeatureCollection {
  if (!report) return emptyFeatureCollection();
  const affectedSet = new Set(closureImpact?.affected_trip_ids ?? []);
  return {
    type: "FeatureCollection",
    features: report.trips.map((trip) => ({
      type: "Feature",
      properties: {
        id: trip.id,
        distance_km: trip.distance_km,
        affected: affectedSet.has(trip.id) ? 1 : 0,
      },
      geometry: {
        type: "LineString",
        coordinates: trip.coordinates,
      },
    })),
  };
}

export function buildStaysGeoJson(report: AnalysisReport | null): GeoJSON.FeatureCollection {
  if (!report) return emptyFeatureCollection();
  return {
    type: "FeatureCollection",
    features: report.stay_points.map((s) => ({
      type: "Feature",
      properties: {
        trip_id: s.trip_id,
        duration_secs: s.duration_secs,
        point_count: s.point_count,
        cell_id: s.cell_id,
      },
      geometry: {
        type: "Point",
        coordinates: [s.lon, s.lat],
      },
    })),
  };
}

export function buildClosureGeoJson(
  closureImpact: ClosureImpactReport | null,
): GeoJSON.FeatureCollection {
  if (!closureImpact || closureImpact.zone_polygon.length < 4) return emptyFeatureCollection();
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          affected_trips: closureImpact.affected_trips,
        },
        geometry: {
          type: "Polygon",
          coordinates: [closureImpact.zone_polygon],
        },
      },
    ],
  };
}

export function buildDetoursGeoJson(
  closureImpact: ClosureImpactReport | null,
): GeoJSON.FeatureCollection {
  if (!closureImpact) return emptyFeatureCollection();
  return {
    type: "FeatureCollection",
    features: closureImpact.detoured_trips.map((t) => ({
      type: "Feature",
      properties: {
        id: t.id,
        detour_delta_km: t.detour_delta_km,
      },
      geometry: {
        type: "LineString",
        coordinates: t.detoured_coordinates,
      },
    })),
  };
}

export function buildDraftGeoJson(
  points: [number, number][],
  mode: DrawMode,
): GeoJSON.FeatureCollection {
  if (points.length === 0 || mode === "idle") return emptyFeatureCollection();
  const features: GeoJSON.Feature[] = points.map((pt, i) => ({
    type: "Feature",
    properties: { idx: i },
    geometry: { type: "Point", coordinates: pt },
  }));

  if (mode === "polygon" && points.length >= 2) {
    features.push({
      type: "Feature",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: points.length >= 3 ? [...points, points[0]] : points,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

export function routeAccentColor(routeId?: string | null): string {
  const normalized = (routeId ?? "").trim().toLowerCase();
  if (!normalized) return "#38bdf8";
  if (normalized === "red" || normalized === "mattapan") return "#ef4444";
  if (normalized === "orange") return "#f97316";
  if (normalized.startsWith("green")) return "#22c55e";
  if (normalized === "blue" || normalized === "a" || normalized === "c" || normalized === "e") {
    return "#3b82f6";
  }
  if (normalized.startsWith("sl") || normalized.includes("silver")) return "#94a3b8";
  if (normalized.startsWith("cr-")) return "#a855f7";
  return "#06b6d4";
}

/**
 * Assigns every decoded GTFS-RT vehicle a guaranteed unique, non-empty `selectionKey`
 * even when an upstream feed emits blank or duplicate `entity_id` values.
 */
export function normalizeTransitVehicles(
  vehicles: readonly GtfsRtVehicle[],
): IndexedTransitVehicle[] {
  const counts = new Map<string, number>();
  return vehicles.map((v, idx) => {
    const trimmed = v.entity_id.trim();
    const base = trimmed.length > 0 ? trimmed : `vehicle-${idx}`;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    const selectionKey = seen === 0 ? base : `${base}#${idx}`;
    return {
      ...v,
      selectionKey,
    };
  });
}

export function buildTransitVehiclesGeoJson(
  vehicles: readonly IndexedTransitVehicle[],
  selectedKey?: string | null,
): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: vehicles
      .filter((v) => isValidLngLat(v.longitude, v.latitude))
      .map((v) => ({
        type: "Feature",
        properties: {
          selection_key: v.selectionKey,
          entity_id: v.entity_id,
          route_id: v.route_id ?? "N/A",
          label: v.label ?? v.vehicle_id ?? (v.entity_id || v.selectionKey),
          trip_id: v.trip_id ?? "",
          bearing: v.bearing ?? null,
          speed_kmh: v.speed_mps != null ? Number((v.speed_mps * 3.6).toFixed(1)) : null,
          color: routeAccentColor(v.route_id),
          selected: selectedKey === v.selectionKey ? 1 : 0,
        },
        geometry: {
          type: "Point",
          coordinates: [v.longitude, clampMercatorLat(v.latitude)],
        },
      })),
  };
}
