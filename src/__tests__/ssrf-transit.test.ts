import { describe, expect, it } from "vitest";
import {
  isPrivateOrReservedIp,
  isPrivateOrReservedIpv6,
  validatePublicFeedUrl,
} from "@/lib/transit/ssrf";
import { GET } from "@/app/api/transit/route";

describe("GTFS-RT SSRF protection and API route", () => {
  it("accepts public HTTPS GTFS-RT URLs", () => {
    const res = validatePublicFeedUrl("https://cdn.mbta.com/realtime/VehiclePositions.pb");
    expect(res.ok).toBe(true);
  });

  it("blocks cloud metadata, loopback, RFC1918, IPv4-mapped IPv6, fe80::/10, HTTP, and credentialed URLs", () => {
    const malicious = [
      "http://169.254.169.254/latest/meta-data/",
      "https://169.254.169.254/latest/meta-data/",
      "https://127.0.0.1/feed.pb",
      "https://localhost/feed.pb",
      "https://10.0.0.5/internal.pb",
      "https://192.168.1.1/feed.pb",
      "https://172.16.0.10/feed.pb",
      "https://[::1]/feed.pb",
      "https://[::ffff:127.0.0.1]/feed.pb",
      "https://[::ffff:10.0.0.5]/feed.pb",
      "https://[fe81::1]/feed.pb",
      "https://[febf::1]/feed.pb",
      "https://user:pass@cdn.mbta.com/realtime/VehiclePositions.pb",
      "http://cdn.mbta.com/realtime/VehiclePositions.pb",
      "https://2130706433/feed.pb",
    ];
    for (const url of malicious) {
      const res = validatePublicFeedUrl(url);
      expect(res.ok, `expected ${url} to be blocked`).toBe(false);
    }
  });

  it("classifies private IPv4 and IPv6 addresses directly for DNS-pinned connections", () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("10.20.30.40")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:7f00:1")).toBe(true);
    expect(isPrivateOrReservedIpv6("[::ffff:a00:5]")).toBe(true);
    expect(isPrivateOrReservedIp("fe9a::1")).toBe(true);
    expect(isPrivateOrReservedIp("192.0.2.1")).toBe(true);
    expect(isPrivateOrReservedIp("192.0.78.24")).toBe(false);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIp("2606:4700:4700::1111")).toBe(false);
  });

  it("returns HTTP 400 when /api/transit receives blocked SSRF URLs including IPv6 forms", async () => {
    for (const badUrl of [
      "http://169.254.169.254/latest/meta-data/",
      "https://[::ffff:127.0.0.1]/feed.pb",
      "https://[fe81::1]/feed.pb",
    ]) {
      const req = new Request(
        `http://localhost:3000/api/transit?url=${encodeURIComponent(badUrl)}`,
      );
      const response = await GET(req);
      expect(response.status).toBe(400);
      const body = (await response.json()) as { status: string; error: string };
      expect(body.status).toBe("error");
      expect(body.error.length).toBeGreaterThan(0);
    }
  });
});
