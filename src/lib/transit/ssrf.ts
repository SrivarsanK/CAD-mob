const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.goog",
]);

function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = nums;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast/reserved
  return false;
}

function isPrivateOrReservedIpv6(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!normalized.includes(":")) return false;
  if (normalized === "::1" || normalized === "::") return true;
  if (normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return true;
  }
  if (normalized.startsWith("::ffff:")) {
    const v4 = normalized.slice("::ffff:".length);
    return isPrivateOrReservedIpv4(v4);
  }
  return false;
}

export type UrlValidationResult =
  | { ok: true; url: URL }
  | { ok: false; reason: string };

/**
 * Validates that a GTFS-RT feed URL is strictly HTTPS on a public host,
 * blocking loopback, RFC1918, link-local, cloud metadata, and credentialed URLs.
 */
export function validatePublicFeedUrl(raw: string): UrlValidationResult {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, reason: "Feed URL must be between 1 and 512 characters." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Invalid feed URL syntax." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Only HTTPS GTFS-RT feed URLs are permitted." };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: "Embedded URL credentials are not permitted." };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    return { ok: false, reason: "Private or local hostnames are blocked." };
  }

  if (isPrivateOrReservedIpv4(host) || isPrivateOrReservedIpv6(host)) {
    return { ok: false, reason: "Private, loopback, or metadata IP addresses are blocked." };
  }

  // Block bare numeric/octal/hex IP encodings (e.g. http://2130706433 or 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) {
    return { ok: false, reason: "Numeric IP literal encodings are blocked." };
  }

  return { ok: true, url: parsed };
}
