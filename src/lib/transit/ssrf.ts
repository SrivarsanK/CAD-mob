import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import https from "node:https";
import net from "node:net";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.goog",
]);

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

export class PayloadTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

export function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b, c] = nums;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24 & 192.0.2.0/24 TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast/reserved
  return false;
}

export function isPrivateOrReservedIpv6(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (!normalized.includes(":")) return false;
  if (
    normalized === "::1" ||
    normalized === "::" ||
    normalized === "0:0:0:0:0:0:0:1" ||
    normalized === "0:0:0:0:0:0:0:0"
  ) {
    return true;
  }
  // Full fe80::/10 link-local, fc00::/7 ULA, ff00::/8 multicast, 100::/64 discard,
  // 2001:db8::/32 documentation, and 64:ff9b::/96 NAT64 well-known prefix
  if (
    /^fe[89ab][0-9a-f]:/.test(normalized) ||
    /^f[cd][0-9a-f]{2}:/.test(normalized) ||
    /^ff[0-9a-f]{2}:/.test(normalized) ||
    normalized.startsWith("100::") ||
    normalized.startsWith("2001:db8:") ||
    normalized.startsWith("64:ff9b:")
  ) {
    return true;
  }
  if (normalized.startsWith("::ffff:")) {
    const v4 = normalized.slice("::ffff:".length);
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v4);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      const lo = parseInt(hex[2], 16);
      return isPrivateOrReservedIpv4(
        [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255].join("."),
      );
    }
    return isPrivateOrReservedIpv4(v4);
  }
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "");
  const version = net.isIP(clean);
  if (version === 4) return isPrivateOrReservedIpv4(clean);
  if (version === 6) return isPrivateOrReservedIpv6(clean);
  return true; // Fail closed for unparseable IP strings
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

  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) {
    return { ok: false, reason: "Numeric IP literal encodings are blocked." };
  }

  return { ok: true, url: parsed };
}

/**
 * Resolves the target hostname under one total wall-clock deadline (and optional caller abort signal),
 * validates EVERY resolved address is public, pins the TLS/HTTPS connection directly to the validated IP,
 * sends Accept-Encoding: identity, rejects redirects, and streams the body under a hard byte budget.
 */
export async function fetchPinnedPublicHttps(
  url: URL,
  options: { maxBytes: number; timeoutMs: number; signal?: AbortSignal },
): Promise<Uint8Array> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const deadlineController = new AbortController();
  const timeoutErr = new Error("Upstream GTFS-RT request exceeded total timeout.");

  const onParentAbort = () => {
    deadlineController.abort(new Error("Upstream GTFS-RT request aborted by caller."));
  };
  if (options.signal) {
    if (options.signal.aborted) {
      throw new Error("Upstream GTFS-RT request aborted by caller.");
    }
    options.signal.addEventListener("abort", onParentAbort, { once: true });
  }

  const deadlineTimer = setTimeout(() => {
    deadlineController.abort(timeoutErr);
  }, options.timeoutMs);

  const cleanupDeadline = () => {
    clearTimeout(deadlineTimer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onParentAbort);
    }
  };

  try {
    let pinnedAddress: string;
    let pinnedFamily: 4 | 6;

    const literalVersion = net.isIP(host);
    if (literalVersion === 4 || literalVersion === 6) {
      if (isPrivateOrReservedIp(host)) {
        throw new SsrfBlockedError("Private, loopback, or reserved IP addresses are blocked.");
      }
      pinnedAddress = host;
      pinnedFamily = literalVersion;
    } else {
      const records = await new Promise<LookupAddress[]>((res, rej) => {
        const onAbort = () => {
          rej(
            deadlineController.signal.reason instanceof Error
              ? deadlineController.signal.reason
              : timeoutErr,
          );
        };
        if (deadlineController.signal.aborted) {
          onAbort();
          return;
        }
        deadlineController.signal.addEventListener("abort", onAbort, { once: true });
        lookup(host, { all: true, verbatim: true })
          .then((addrs) => {
            deadlineController.signal.removeEventListener("abort", onAbort);
            res(addrs);
          })
          .catch((err) => {
            deadlineController.signal.removeEventListener("abort", onAbort);
            rej(err);
          });
      });

      if (records.length === 0) {
        throw new Error("Upstream hostname did not resolve.");
      }
      for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
          throw new SsrfBlockedError("Hostname resolved to a private or reserved IP address.");
        }
      }
      pinnedAddress = records[0].address;
      pinnedFamily = records[0].family === 6 ? 6 : 4;
    }

    return await new Promise<Uint8Array>((resolvePromise, rejectPromise) => {
      let settled = false;
      let activeReq: ReturnType<typeof https.request> | null = null;
      let activeRes: import("node:http").IncomingMessage | null = null;

      const onAbort = () => {
        const reason =
          deadlineController.signal.reason instanceof Error
            ? deadlineController.signal.reason
            : timeoutErr;
        activeRes?.destroy();
        activeReq?.destroy(reason);
        finish(reason);
      };

      const finish = (err: Error | null, data?: Uint8Array) => {
        if (settled) return;
        settled = true;
        deadlineController.signal.removeEventListener("abort", onAbort);
        if (err) rejectPromise(err);
        else resolvePromise(data ?? new Uint8Array());
      };

      if (deadlineController.signal.aborted) {
        onAbort();
        return;
      }
      deadlineController.signal.addEventListener("abort", onAbort, { once: true });

      const req = https.request(
        {
          protocol: "https:",
          hostname: url.hostname,
          port: url.port ? Number(url.port) : 443,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          servername: literalVersion === 0 ? host : undefined,
          rejectUnauthorized: true,
          headers: {
            Host: url.host,
            Accept: "application/x-protobuf, application/octet-stream",
            "Accept-Encoding": "identity",
            "User-Agent": "CAD-Mob/1.0",
          },
          lookup: (_hostname, _opts, cb) => {
            cb(null, [{ address: pinnedAddress, family: pinnedFamily }]);
          },
        },
        (res) => {
          activeRes = res;
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            res.destroy();
            req.destroy();
            finish(new SsrfBlockedError("Redirects are disabled for GTFS-RT proxy requests."));
            return;
          }
          if (status < 200 || status >= 300) {
            res.destroy();
            req.destroy();
            finish(new Error(`Upstream HTTP ${status}`));
            return;
          }

          const contentLengthHeader = res.headers["content-length"];
          if (contentLengthHeader) {
            const declared = Number(contentLengthHeader);
            if (Number.isFinite(declared) && declared > options.maxBytes) {
              res.destroy();
              req.destroy();
              finish(new PayloadTooLargeError("Upstream GTFS-RT feed exceeds 5 MiB safety limit."));
              return;
            }
          }

          const chunks: Buffer[] = [];
          let total = 0;

          res.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > options.maxBytes) {
              res.destroy();
              req.destroy();
              finish(new PayloadTooLargeError("Upstream GTFS-RT feed exceeds 5 MiB safety limit."));
              return;
            }
            chunks.push(chunk);
          });

          res.on("end", () => {
            if (settled) return;
            const combined = Buffer.concat(chunks, total);
            finish(null, new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength));
          });

          res.on("error", (err) => finish(err));
        },
      );
      activeReq = req;

      req.on("error", (err) => finish(err));
      req.end();
    });
  } finally {
    cleanupDeadline();
  }
}
