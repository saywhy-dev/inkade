import { ignoreExpectedError, isSafeExternalUrl } from "@inkade/core/pure";

function isBlockedIpv4(host: string): boolean {
  const parts = host.split(".").map((part) => Number(part));
  if (parts.length !== 4) return false;
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = parts as [number, number, number, number];
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local + cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 0) || // IETF protocol assignments
    (a === 192 && b === 88 && c === 99) || // 6to4 relay
    (a === 192 && b === 168) || // private
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast + reserved
  );
}

function parseIpv6Hextets(bare: string): number[] | null {
  let working = bare.toLowerCase();
  if (!working || working.includes("%")) return null;

  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const v4Part = working.slice(lastColon + 1);
    const v4Segments = v4Part.split(".");
    if (v4Segments.length !== 4 || !v4Segments.every((s) => /^\d{1,3}$/.test(s))) {
      return null;
    }
    const octets = v4Segments.map((s) => Number.parseInt(s, 10));
    if (octets.some((n) => n < 0 || n > 255)) return null;
    const [a, b, c, d] = octets as [number, number, number, number];
    working = `${working.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) return [];
    const groups = segment.split(":");
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0] ?? "");
    const right = parseGroups(doubleColonParts[1] ?? "");
    if (!left || !right || left.length + right.length >= 8) return null;
    const zeros = new Array<number>(8 - left.length - right.length).fill(0);
    return [...left, ...zeros, ...right];
  }

  const full = parseGroups(working);
  return full && full.length === 8 ? full : null;
}

function isSpecialPrefixIpv6(h: readonly [number, number, number, number, number, number]): boolean {
  const [h0, h1, h2, h3, h4, h5] = h;
  const allZero0to3 = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0;
  // Unspecified ::/128, loopback ::1/128, IPv4-compatible ::/96, IPv4-mapped ::ffff:0:0/96
  if (allZero0to3 && h4 === 0 && (h5 === 0 || h5 === 0xffff)) return true;
  // IPv4-translated ::ffff:0:0:0/96 (RFC 2765 / RFC 6145)
  if (allZero0to3 && h4 === 0xffff && h5 === 0) return true;
  // NAT64 well-known 64:ff9b::/96 & local-use 64:ff9b:1::/48
  if (h0 === 0x0064 && h1 === 0xff9b && ((h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) || h2 === 1)) {
    return true;
  }
  // Discard-only 100::/64
  return h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0;
}

function isReservedOrScopedIpv6(h: readonly [number, number, number]): boolean {
  const [h0, h1, h2] = h;
  // IETF protocol assignments 2001::/23 (Teredo, benchmarking, AMT, AS112-v6, ORCHID,
  // ORCHIDv2, Drone Remote ID) & documentation 2001:db8::/32 (RFC 3849)
  if (h0 === 0x2001 && (h1 <= 0x01ff || h1 === 0x0db8)) return true;
  // 6to4 2002::/16 (matches server ipaddr.js where range() === "6to4" !== "unicast")
  if (h0 === 0x2002) return true;
  // AS112-v6 direct delegation 2620:4f:8000::/48
  if (h0 === 0x2620 && h1 === 0x004f && h2 === 0x8000) return true;
  // Documentation 3fff::/20 (RFC 9637) & Segment Routing SRv6 SIDs 5f00::/16 (RFC 9602)
  if ((h0 === 0x3fff && (h1 & 0xf000) === 0) || h0 === 0x5f00) return true;
  // ULA fc00::/7, link-local fe80::/10, deprecated site-local fec0::/10, multicast ff00::/8
  const prefix10 = h0 & 0xffc0;
  return (h0 & 0xfe00) === 0xfc00 || prefix10 === 0xfe80 || prefix10 === 0xfec0 || (h0 & 0xff00) === 0xff00;
}

function isBlockedIpv6(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!bare || bare.includes("%")) return true;
  const h = parseIpv6Hextets(bare);
  // Fail closed on malformed/unparseable IPv6 literals.
  if (!h) return true;
  const [h0, h1, h2, h3, h4, h5] = h as [number, number, number, number, number, number];
  return isSpecialPrefixIpv6([h0, h1, h2, h3, h4, h5]) || isReservedOrScopedIpv6([h0, h1, h2]);
}

/**
 * Public wildcard-DNS providers resolve any `a.b` label to an IP embedded in the hostname, so
 * `127-0-0-1.nip.io` reaches loopback while looking like an ordinary public domain. The guard
 * cannot resolve DNS, so these suffixes are rejected outright.
 */
const WILDCARD_DNS_SUFFIXES = [
  "nip.io",
  "sslip.io",
  "lvh.me",
  "localtest.me",
  "xip.io",
  "traefik.me",
  "vcap.me",
  "localho.st",
  "localdomain",
] as const;

function isWildcardDnsHost(host: string): boolean {
  return WILDCARD_DNS_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Fail-closed allowlist for the `INKADE_PROXY_FETCH` background bridge: only absolute http(s)
 * URLs whose host is not loopback/private/link-local/CGNAT/ULA/metadata or a `.local`/`.internal` name.
 */
export function isSafeProxyFetchTarget(raw: string): boolean {
  if (!isSafeExternalUrl(raw)) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return false;
  }
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "metadata" ||
    host === "instance-data"
  ) {
    return false;
  }
  if (isWildcardDnsHost(host)) return false;
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home.arpa")) {
    return false;
  }
  if (host.startsWith("[")) return !isBlockedIpv6(host);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return !isBlockedIpv4(host);
  // Although DNS names are not resolved here, the wildcard-DNS suffixes above are rejected
  // because they deterministically resolve to an IP encoded in the hostname.
  return true;
}
