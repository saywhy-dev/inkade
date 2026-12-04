import { lookup as dnsLookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { InkadeError } from "@inkade/core";

export type DnsResolver = (hostname: string) => Promise<readonly string[]>;
export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** The three knobs every outbound-fetch service exposes to tests. */
export interface SafeFetchTestTransport {
  readonly fetchFn?: FetchFn | undefined;
  readonly resolveDns?: DnsResolver | undefined;
  readonly allowLocalForTest?: boolean | undefined;
}

/** Resolved, mutable transport a service holds for the lifetime of its process. */
export interface SafeFetchTransport {
  fetchFn: FetchFn;
  resolveDns: DnsResolver;
  allowLocalForTest: boolean;
}

export function createSafeFetchTransport(
  transport?: SafeFetchTestTransport,
): SafeFetchTransport {
  return {
    fetchFn: transport?.fetchFn ?? ((input, init) => fetch(input, init)),
    resolveDns: transport?.resolveDns ?? defaultDnsResolver,
    allowLocalForTest: transport?.allowLocalForTest ?? false,
  };
}

/** Applies whichever test overrides are present, leaving the rest at their current value. */
export function applySafeFetchTransport(
  target: SafeFetchTransport,
  transport: SafeFetchTestTransport,
): void {
  if (transport.fetchFn !== undefined) target.fetchFn = transport.fetchFn;
  if (transport.resolveDns !== undefined) target.resolveDns = transport.resolveDns;
  if (transport.allowLocalForTest !== undefined) {
    target.allowLocalForTest = transport.allowLocalForTest;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
  "0.0.0.0",
]);

const NAT64_WELL_KNOWN_CIDR = ipaddr.IPv6.parseCIDR("64:ff9b::/96");
const NAT64_LOCAL_CIDR = ipaddr.IPv6.parseCIDR("64:ff9b:1::/48");

function cleanIpLiteral(rawIp: string): string {
  const unbracketed = rawIp.trim().replace(/^\[|\]$/g, "");
  const zoneIdx = unbracketed.indexOf("%");
  return (zoneIdx >= 0 ? unbracketed.slice(0, zoneIdx) : unbracketed).trim();
}

/**
 * Checks whether an IPv4/IPv6 literal belongs to any private, loopback, link-local,
 * CGNAT, NAT64, mapped, multicast, or otherwise non-public-unicast range.
 * Fails closed (`true`) on unparseable input.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = cleanIpLiteral(rawIp);
  if (!cleaned || !ipaddr.isValid(cleaned)) {
    return true;
  }

  try {
    const parsed = ipaddr.parse(cleaned);
    if (parsed instanceof ipaddr.IPv4) {
      return parsed.range() !== "unicast";
    }
    if (parsed.isIPv4MappedAddress()) {
      return parsed.toIPv4Address().range() !== "unicast";
    }
    if (parsed.match(NAT64_WELL_KNOWN_CIDR) || parsed.match(NAT64_LOCAL_CIDR)) {
      return true;
    }
    return parsed.range() !== "unicast";
  } catch {
    return true;
  }
}

export async function defaultDnsResolver(hostname: string): Promise<readonly string[]> {
  const entries = await dnsLookup(hostname, { all: true });
  return entries.map((e) => e.address);
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  resolveDns: DnsResolver = defaultDnsResolver,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new InkadeError("VALIDATION_ERROR", `Invalid URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new InkadeError(
      "FORBIDDEN",
      `URL protocol "${parsed.protocol}" is blocked by SSRF policy`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new InkadeError("FORBIDDEN", "URLs with embedded credentials are not allowed");
  }

  const hostname = parsed.hostname.toLowerCase();
  const bareHost = cleanIpLiteral(hostname);
  if (!bareHost) {
    throw new InkadeError("VALIDATION_ERROR", "URL hostname is empty");
  }

  if (
    BLOCKED_HOSTNAMES.has(bareHost) ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost.endsWith(".internal")
  ) {
    throw new InkadeError(
      "FORBIDDEN",
      `Target host "${bareHost}" is blocked by SSRF policy`,
    );
  }

  if (ipaddr.isValid(bareHost)) {
    if (isPrivateOrReservedIp(bareHost)) {
      throw new InkadeError(
        "FORBIDDEN",
        `Target IP "${bareHost}" is in a private or reserved network range`,
      );
    }
    return parsed;
  }

  let resolvedIps: readonly string[];
  try {
    resolvedIps = await resolveDns(bareHost);
  } catch (err) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Failed to resolve hostname "${bareHost}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (resolvedIps.length === 0) {
    throw new InkadeError("VALIDATION_ERROR", `Hostname "${bareHost}" resolved to no addresses`);
  }

  for (const ip of resolvedIps) {
    if (isPrivateOrReservedIp(ip)) {
      throw new InkadeError(
        "FORBIDDEN",
        `Target host "${bareHost}" resolved to blocked IP "${ip}"`,
      );
    }
  }

  return parsed;
}

export async function readBytesWithLimit(response: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Remote response exceeds maximum allowed size of ${maxBytes} bytes`,
      );
    }
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Remote response exceeds maximum allowed size of ${maxBytes} bytes`,
      );
    }
    return buf;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Remote response exceeds maximum allowed size of ${maxBytes} bytes`,
        );
      }
      chunks.push(value);
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
