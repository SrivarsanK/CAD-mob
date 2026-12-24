import { describe, expect, it } from "vitest";
import { validatePublicFeedUrl } from "@/lib/transit/ssrf";
import { GET } from "@/app/api/transit/route";

describe("GTFS-RT SSRF protection and API route", () => {
  it("accepts public HTTPS GTFS-RT URLs", () => {
    const res = validatePublicFeedUrl("https://cdn.mbta.com/realtime/VehiclePositions.pb");
    expect(res.ok).toBe(true);
  });

  it("blocks cloud metadata, loopback, RFC1918, HTTP, and credentialed URLs", () => {
    const malicious = [
      "http://169.254.169.254/latest/meta-data/",
      "https://169.254.169.254/latest/meta-data/",
      "https://127.0.0.1/feed.pb",
      "https://localhost/feed.pb",
      "https://10.0.0.5/internal.pb",
      "https://192.168.1.1/feed.pb",
      "https://172.16.0.10/feed.pb",
      "https://[::1]/feed.pb",
      "https://user:pass@cdn.mbta.com/realtime/VehiclePositions.pb",
      "http://cdn.mbta.com/realtime/VehiclePositions.pb",
      "https://2130706433/feed.pb",
    ];
    for (const url of malicious) {
      const res = validatePublicFeedUrl(url);
      expect(res.ok, `expected ${url} to be blocked`).toBe(false);
    }
  });

  it("returns HTTP 400 when /api/transit receives a blocked SSRF URL", async () => {
    const req = new Request(
      "http://localhost:3000/api/transit?url=http://169.254.169.254/latest/meta-data/",
    );
    const response = await GET(req);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { status: string; error: string };
    expect(body.status).toBe("error");
    expect(body.error.length).toBeGreaterThan(0);
  });
});
