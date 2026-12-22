import type { LookupAddress, LookupOptions } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import ipaddr from "ipaddr.js";
import { ignoreExpectedError, InkadeError } from "@inkade/core";

export const DEFAULT_SAFE_FETCH_TIMEOUT_MS = 15_000;

interface ServerDeadlineSignal {
  readonly signal: AbortSignal;
  readonly cleanup: () => void;
}

const responseDeadlines = new WeakMap<Response, ServerDeadlineSignal>();

function createServerTimeoutError(message: string): Error {
  const err = new Error(message);
  err.name = "TimeoutError";
  return err;
}

function createServerDeadlineSignal(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number | undefined,
  message: string,
): ServerDeadlineSignal {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cleaned = false;
  const onCallerAbort = (): void => {
    if (!controller.signal.aborted) {
      controller.abort(callerSignal ? abortReasonFromSignal(callerSignal) : new DOMException("The operation was aborted.", "AbortError"));
    }
  };
  if (callerSignal) {
    if (callerSignal.aborted) onCallerAbort();
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  if (!controller.signal.aborted && typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timer = null;
      if (!controller.signal.aborted) controller.abort(createServerTimeoutError(message));
    }, timeoutMs);
    timer.unref?.();
  }
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    callerSignal?.removeEventListener("abort", onCallerAbort);
  };
  return { signal: controller.signal, cleanup };
}

function racePromiseWithSignal<T>(operation: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return operation;
  if (signal.aborted) {
    void operation.then(undefined, () => undefined);
    return Promise.reject(abortReasonFromSignal(signal));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      reject(abortReasonFromSignal(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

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

const customFetchTransports = new WeakMap<SafeFetchTransport, boolean>();

export function createSafeFetchTransport(
  transport?: SafeFetchTestTransport,
): SafeFetchTransport {
  const result: SafeFetchTransport = {
    fetchFn: transport?.fetchFn ?? ((input, init) => fetch(input, init)),
    resolveDns: transport?.resolveDns ?? defaultDnsResolver,
    allowLocalForTest: transport?.allowLocalForTest ?? false,
  };
  customFetchTransports.set(result, transport?.fetchFn !== undefined);
  return result;
}

/** Applies whichever test overrides are present, leaving the rest at their current value. */
export function applySafeFetchTransport(
  target: SafeFetchTransport,
  transport: SafeFetchTestTransport,
): void {
  if (transport.fetchFn !== undefined) {
    target.fetchFn = transport.fetchFn;
    customFetchTransports.set(target, true);
  }
  if (transport.resolveDns !== undefined) target.resolveDns = transport.resolveDns;
  if (transport.allowLocalForTest !== undefined) {
    target.allowLocalForTest = transport.allowLocalForTest;
  }
}

export function hasCustomFetchTransport(transport: SafeFetchTransport): boolean {
  return customFetchTransports.get(transport) === true;
}

const CLOUD_METADATA_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.azure.internal",
  "metadata",
  "instance-data",
  "0.0.0.0",
]);

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  ...CLOUD_METADATA_HOSTNAMES,
]);

const NAT64_WELL_KNOWN_CIDR = ipaddr.IPv6.parseCIDR("64:ff9b::/96");
const NAT64_LOCAL_CIDR = ipaddr.IPv6.parseCIDR("64:ff9b:1::/48");
const AWS_IMDS_IPV6_CIDR = ipaddr.IPv6.parseCIDR("fd00:ec2::/112");
const ALIYUN_METADATA_IPV4 = "100.100.100.200";
const BLOCKED_CLOUD_METADATA_RANGES = new Set([
  "linkLocal",
  "unspecified",
  "multicast",
  "broadcast",
  "reserved",
  "rfc6052",
  "6to4",
  "teredo",
]);

/**
 * Strips IPv6 brackets and zone identifiers so `ipaddr.js` can parse the literal.
 */
export function cleanIpLiteral(rawIp: string): string {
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
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return true;
  }
}

function isBlockedIpv4(parsed: ipaddr.IPv4): boolean {
  return parsed.toNormalizedString() === ALIYUN_METADATA_IPV4 ||
    BLOCKED_CLOUD_METADATA_RANGES.has(parsed.range());
}

function isCloudMetadataOrBlockedRangeIp(rawIp: string): boolean {
  const cleaned = cleanIpLiteral(rawIp);
  if (!cleaned || !ipaddr.isValid(cleaned)) {
    return true;
  }
  try {
    const parsed = ipaddr.parse(cleaned);
    if (parsed instanceof ipaddr.IPv4) {
      return isBlockedIpv4(parsed);
    }
    if (parsed.isIPv4MappedAddress()) {
      return isBlockedIpv4(parsed.toIPv4Address());
    }
    if (parsed.match(AWS_IMDS_IPV6_CIDR)) {
      return true;
    }
    if (parsed.match(NAT64_WELL_KNOWN_CIDR) || parsed.match(NAT64_LOCAL_CIDR)) {
      return true;
    }
    return BLOCKED_CLOUD_METADATA_RANGES.has(parsed.range());
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return true;
  }
}

/**
 * Rejects hosts that can only be a cloud metadata service: metadata hostnames, `.internal`
 * suffixes, link-local IPv4/IPv6 literals, the unspecified address, and IPv4-mapped/NAT64/
 * 6to4/teredo forms of those addresses. Allows ordinary private LAN / loopback hosts.
 */
export function assertNoCloudMetadataAddress(rawHost: string, contextLabel = "Target host"): void {
  const host = cleanIpLiteral(rawHost).toLowerCase().replace(/\.+$/, "");
  if (!host) {
    throw new InkadeError("FORBIDDEN", `${contextLabel} hostname is empty`);
  }
  const isMetadataHostname =
    CLOUD_METADATA_HOSTNAMES.has(host) || host.endsWith(".internal");
  if (!ipaddr.isValid(host)) {
    if (isMetadataHostname) {
      throw new InkadeError("FORBIDDEN", `Blocked ${contextLabel.toLowerCase()} "${host}"`);
    }
    return;
  }
  if (isCloudMetadataOrBlockedRangeIp(host)) {
    throw new InkadeError("FORBIDDEN", `Blocked ${contextLabel.toLowerCase()} "${host}"`);
  }
}

export async function defaultDnsResolver(hostname: string): Promise<readonly string[]> {
  const entries = await dnsLookup(hostname, { all: true });
  return entries.map((e) => e.address);
}

export interface SafeResolvedUrl {
  readonly url: URL;
  readonly hostname: string;
  readonly resolvedIps: readonly string[];
}

function parseHttpUrlBasic(rawUrl: string): { readonly url: URL; readonly bareHost: string } {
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

  return { url: parsed, bareHost };
}

export async function resolveSafeExternalUrl(
  rawUrl: string,
  resolveDns: DnsResolver = defaultDnsResolver,
  options?: { readonly signal?: AbortSignal | undefined },
): Promise<SafeResolvedUrl> {
  const signal = options?.signal;
  if (signal?.aborted) {
    throw abortReasonFromSignal(signal);
  }
  const { url: parsed, bareHost } = parseHttpUrlBasic(rawUrl);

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
    return { url: parsed, hostname: bareHost, resolvedIps: [bareHost] };
  }

  let resolvedIps: readonly string[];
  try {
    resolvedIps = await racePromiseWithSignal(resolveDns(bareHost), signal);
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError"))) {
      throw signal?.aborted ? abortReasonFromSignal(signal) : err;
    }
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Failed to resolve hostname "${bareHost}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (resolvedIps.length === 0) {
    throw new InkadeError("VALIDATION_ERROR", `Hostname "${bareHost}" resolved to no addresses`);
  }

  const cleanedIps: string[] = [];
  for (const ip of resolvedIps) {
    if (isPrivateOrReservedIp(ip)) {
      throw new InkadeError(
        "FORBIDDEN",
        `Target host "${bareHost}" resolved to blocked IP "${ip}"`,
      );
    }
    cleanedIps.push(cleanIpLiteral(ip));
  }

  return { url: parsed, hostname: bareHost, resolvedIps: cleanedIps };
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  resolveDns: DnsResolver = defaultDnsResolver,
): Promise<URL> {
  const resolved = await resolveSafeExternalUrl(rawUrl, resolveDns);
  return resolved.url;
}

interface PinnedLookupEntry {
  readonly address: string;
  readonly family: 4 | 6;
}

function toPinnedLookupEntries(resolvedIps: readonly string[]): readonly PinnedLookupEntry[] {
  const entries: PinnedLookupEntry[] = [];
  for (const rawIp of resolvedIps) {
    const cleaned = cleanIpLiteral(rawIp);
    if (!cleaned || !ipaddr.isValid(cleaned)) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid pinned IP address "${rawIp}"`);
    }
    const parsed = ipaddr.parse(cleaned);
    entries.push({
      address: cleaned,
      family: parsed.kind() === "ipv6" ? 6 : 4,
    });
  }
  if (entries.length === 0) {
    throw new InkadeError("VALIDATION_ERROR", "No pinned IP addresses available for connection");
  }
  return entries;
}

function abortReasonFromSignal(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException("The operation was aborted.", "AbortError");
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/**
 * Executes an HTTP/HTTPS request over `node:http`/`node:https` with DNS `lookup` strictly pinned
 * to the validated IP addresses (and `agent: false` so sockets cannot be reused across resolutions).
 * Preserves the original `Host` header and TLS SNI `servername`.
 */
export async function pinnedNodeFetch(
  url: URL,
  resolvedIps: readonly string[],
  init?: RequestInit,
): Promise<Response> {
  const ownedDeadline = createServerDeadlineSignal(
    init?.signal,
    init?.signal ? undefined : DEFAULT_SAFE_FETCH_TIMEOUT_MS,
    `Upstream request timed out after ${DEFAULT_SAFE_FETCH_TIMEOUT_MS}ms`,
  );
  return pinnedNodeFetchWithDeadline(url, resolvedIps, init, ownedDeadline);
}

async function pinnedNodeFetchWithDeadline(
  url: URL,
  resolvedIps: readonly string[],
  init: RequestInit | undefined,
  ownedDeadline: ServerDeadlineSignal,
): Promise<Response> {
  let pinnedEntries: readonly PinnedLookupEntry[];
  try {
    pinnedEntries = toPinnedLookupEntries(resolvedIps);
  } catch (err) {
    ownedDeadline.cleanup();
    throw err;
  }
  const signal = ownedDeadline.signal;
  if (signal.aborted) {
    ownedDeadline.cleanup();
    throw abortReasonFromSignal(signal);
  }

  const method = (init?.method ?? "GET").toUpperCase();
  const headers = new Headers(init?.headers);
  let bodyBuffer: Buffer | null = null;
  if (init?.body !== undefined && init.body !== null) {
    const bodyWrapper = new Response(init.body);
    if (!headers.has("content-type")) {
      const inferredCt = bodyWrapper.headers.get("content-type");
      if (inferredCt) {
        headers.set("content-type", inferredCt);
      }
    }
    try {
      bodyBuffer = Buffer.from(await racePromiseWithSignal(bodyWrapper.arrayBuffer(), signal));
    } catch (err) {
      ownedDeadline?.cleanup();
      throw err;
    }
    if (!headers.has("content-length")) {
      headers.set("content-length", String(bodyBuffer.byteLength));
    }
  }

  const nodeHeaders: Record<string, string> = {};
  headers.forEach((value, key) => {
    nodeHeaders[key] = value;
  });

  const bareHostname = cleanIpLiteral(url.hostname);
  const port = url.port
    ? Number(url.port)
    : url.protocol === "https:"
      ? 443
      : 80;
  const path = `${url.pathname || "/"}${url.search}`;

  const pinnedLookup = (
    _hostname: string,
    opts: LookupOptions | number | undefined,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void,
  ) => {
    const options: LookupOptions = typeof opts === "object" && opts !== null ? opts : {};
    const requestedFamily = options.family === 4 || options.family === 6 ? options.family : 0;
    const matching = requestedFamily
      ? pinnedEntries.filter((entry) => entry.family === requestedFamily)
      : pinnedEntries;
    const candidates = matching.length > 0 ? matching : pinnedEntries;
    if (options.all) {
      const addresses: LookupAddress[] = candidates.map((entry) => ({
        address: entry.address,
        family: entry.family,
      }));
      callback(null, addresses);
      return;
    }
    const first = candidates[0]!;
    callback(null, first.address, first.family);
  };

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let bodySettled = false;
    let signalCleaned = false;
    let bodyController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let incoming: http.IncomingMessage | null = null;
    const cleanupSignal = () => {
      if (signalCleaned) return;
      signalCleaned = true;
      signal.removeEventListener("abort", onAbort);
      ownedDeadline.cleanup();
    };
    const failRequest = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const failBody = (err: unknown) => {
      if (bodySettled || !bodyController) return;
      bodySettled = true;
      cleanupSignal();
      const reason = err instanceof Error ? err : new Error(String(err));
      try {
        bodyController.error(reason);
      } catch (streamErr) {
        ignoreExpectedError(streamErr, "stream_closed");
      }
    };
    const destroyUpstream = (reason: Error) => {
      // Capture the socket before destroying the IncomingMessage, which clears its reference.
      const socket = incoming?.socket ?? req.socket;
      try {
        incoming?.destroy(reason);
      } catch (destroyErr) {
        ignoreExpectedError(destroyErr, "cleanup_best_effort");
      }
      // Destroying the IncomingMessage alone does not always release the TCP socket when a
      // consumer is streaming the body: explicitly close the underlying socket as well.
      try {
        socket?.destroy(reason);
      } catch (destroyErr) {
        ignoreExpectedError(destroyErr, "cleanup_best_effort");
      }
      try {
        req.destroy(reason);
      } catch (destroyErr) {
        ignoreExpectedError(destroyErr, "cleanup_best_effort");
      }
    };

    const requestFn = url.protocol === "https:" ? https.request : http.request;
    const req = requestFn(
      {
        hostname: bareHostname,
        port,
        path,
        method,
        headers: nodeHeaders,
        agent: false,
        // @types/node types ClientRequestArgs['lookup'] with single-address LookupOneOptions
        // even though Node's http runtime supports `{ all: true }` returning LookupAddress[].
        lookup: pinnedLookup as unknown as NonNullable<http.RequestOptions["lookup"]>,
        ...(url.protocol === "https:" && !ipaddr.isValid(bareHostname)
          ? { servername: bareHostname }
          : {}),
      },
      (inc) => {
        if (settled) {
          inc.resume();
          return;
        }
        settled = true;
        incoming = inc;

        const resHeaders = new Headers();
        for (const [key, val] of Object.entries(inc.headers)) {
          if (Array.isArray(val)) {
            for (const item of val) resHeaders.append(key, item);
          } else if (val !== undefined) {
            resHeaders.set(key, val);
          }
        }

        const status = inc.statusCode ?? 200;
        const isNullBody = NULL_BODY_STATUSES.has(status) || method === "HEAD";
        if (isNullBody) {
          cleanupSignal();
          inc.resume();
          resolve(
            new Response(null, {
              status,
              statusText: inc.statusMessage ?? "",
              headers: resHeaders,
            }),
          );
          return;
        }

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            bodyController = controller;
            inc.on("data", (chunk: Buffer | Uint8Array | string) => {
              if (bodySettled || signal?.aborted) return;
              const bytes =
                typeof chunk === "string"
                  ? new TextEncoder().encode(chunk)
                  : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
              try {
                controller.enqueue(bytes);
              } catch {
                bodySettled = true;
                cleanupSignal();
                inc.destroy();
              }
            });
            inc.on("end", () => {
              if (bodySettled) return;
              bodySettled = true;
              cleanupSignal();
              try {
                controller.close();
              } catch (streamErr) {
                ignoreExpectedError(streamErr, "stream_closed");
              }
            });
            inc.on("error", (err) => {
              failBody(err);
            });
            inc.on("close", () => {
              failBody(new Error("Upstream response closed before the body completed"));
            });
          },
          cancel(reason) {
            if (bodySettled) return;
            bodySettled = true;
            cleanupSignal();
            try {
              inc.destroy(reason instanceof Error ? reason : undefined);
            } catch (destroyErr) {
              ignoreExpectedError(destroyErr, "cleanup_best_effort");
            }
          },
        });
        resolve(
          new Response(stream, {
            status,
            statusText: inc.statusMessage ?? "",
            headers: resHeaders,
          }),
        );
      },
    );

    const onAbort = () => {
      if (!signal) return;
      const reason = abortReasonFromSignal(signal);
      if (!settled) {
        destroyUpstream(reason);
        failRequest(reason);
        return;
      }
      destroyUpstream(reason);
      failBody(reason);
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    req.on("error", failRequest);
    if (bodyBuffer && bodyBuffer.byteLength > 0) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface SafeFetchExternalOptions {
  readonly transport?: SafeFetchTransport | undefined;
  readonly resolveDns?: DnsResolver | undefined;
  readonly fetchFn?: FetchFn | undefined;
  readonly hasCustomFetchFn?: boolean | undefined;
  readonly allowLocalForTest?: boolean | undefined;
  readonly maxRedirects?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly init?: RequestInit | undefined;
}

/**
 * Performs an SSRF-safe HTTP/HTTPS fetch with redirect hop re-validation, DNS IP pinning, and
 * one shared deadline spanning DNS resolution, redirects, headers, and `readBytesWithLimit`.
 */
export async function safeFetchExternal(
  rawUrl: string,
  options: SafeFetchExternalOptions = {},
): Promise<{ readonly finalUrl: string; readonly response: Response }> {
  const allowLocal =
    options.allowLocalForTest ?? options.transport?.allowLocalForTest ?? false;
  const resolveDns =
    options.resolveDns ?? options.transport?.resolveDns ?? defaultDnsResolver;
  const useCustomFetchFn =
    options.hasCustomFetchFn ??
    (options.transport ? hasCustomFetchTransport(options.transport) : options.fetchFn !== undefined);
  const customFetchFn = options.fetchFn ?? options.transport?.fetchFn;
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? DEFAULT_SAFE_FETCH_TIMEOUT_MS;
  const deadline = createServerDeadlineSignal(
    options.init?.signal,
    timeoutMs,
    `External fetch timed out after ${timeoutMs}ms`,
  );

  let currentUrl = rawUrl;
  let handoffToResponse = false;
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (deadline.signal.aborted) {
        throw abortReasonFromSignal(deadline.signal);
      }
      let validatedUrl: URL;
      let resolvedIps: readonly string[] = [];
      if (!allowLocal) {
        const safe = await resolveSafeExternalUrl(currentUrl, resolveDns, {
          signal: deadline.signal,
        });
        validatedUrl = safe.url;
        resolvedIps = safe.resolvedIps;
      } else {
        validatedUrl = parseHttpUrlBasic(currentUrl).url;
      }

      if (deadline.signal.aborted) {
        throw abortReasonFromSignal(deadline.signal);
      }
      const requestInit: RequestInit = {
        ...options.init,
        signal: deadline.signal,
        redirect: "manual",
      };

      let response: Response;
      if (useCustomFetchFn && customFetchFn) {
        response = await racePromiseWithSignal(
          customFetchFn(validatedUrl.toString(), requestInit),
          deadline.signal,
        );
      } else if (!allowLocal) {
        response = await pinnedNodeFetch(validatedUrl, resolvedIps, requestInit);
      } else {
        response = await racePromiseWithSignal(
          fetch(validatedUrl.toString(), requestInit),
          deadline.signal,
        );
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel().catch((err: unknown) => {
          ignoreExpectedError(err, "stream_closed");
        });
        if (deadline.signal.aborted) {
          throw abortReasonFromSignal(deadline.signal);
        }
        if (!location) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            `Redirect response (${response.status}) missing Location header`,
          );
        }
        currentUrl = new URL(location, validatedUrl).toString();
        continue;
      }

      if (response.body) {
        responseDeadlines.set(response, deadline);
        handoffToResponse = true;
      }
      return { finalUrl: validatedUrl.toString(), response };
    }

    throw new InkadeError("VALIDATION_ERROR", `Too many redirects (>${maxRedirects})`);
  } finally {
    if (!handoffToResponse) {
      deadline.cleanup();
    }
  }
}

/**
 * Returns a `FetchFn` bound to a `SafeFetchTransport` that validates and pins resolved IP
 * addresses at connection time whenever live sockets are used (while preserving custom test mocks).
 */
export function createPinnedFetchForTransport(
  transport: SafeFetchTransport,
  options?: {
    readonly allowPrivateLoopback?: boolean | undefined;
    readonly rejectRedirects?: boolean | undefined;
  },
): FetchFn {
  if (hasCustomFetchTransport(transport) || transport.allowLocalForTest) {
    return transport.fetchFn;
  }

  const allowPrivateLoopback = options?.allowPrivateLoopback === true;
  const rejectRedirects = options?.rejectRedirects !== false;

  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === "string" ? input : input.toString();
    // Always bridge caller `AbortSignal` onto an owned `AbortController` so intermediate
    // `addEventListener`/`removeEventListener` cycles (DNS lookup, request body buffering) never
    // drop listener count to zero on Bun's `AbortSignal.timeout(...)` and disarm its timer.
    const deadline = createServerDeadlineSignal(
      init?.signal,
      init?.signal ? undefined : DEFAULT_SAFE_FETCH_TIMEOUT_MS,
      `Upstream request timed out after ${DEFAULT_SAFE_FETCH_TIMEOUT_MS}ms`,
    );
    const effectiveSignal = deadline.signal;
    let targetUrl: URL;
    let resolvedIps: readonly string[];

    try {
      if (!allowPrivateLoopback) {
        const safe = await resolveSafeExternalUrl(rawUrl, transport.resolveDns, {
          signal: effectiveSignal,
        });
        targetUrl = safe.url;
        resolvedIps = safe.resolvedIps;
      } else {
        const { url, bareHost } = parseHttpUrlBasic(rawUrl);
        if (BLOCKED_HOSTNAMES.has(bareHost) && bareHost !== "localhost" && bareHost !== "localhost.localdomain") {
          throw new InkadeError("FORBIDDEN", `Target host "${bareHost}" is blocked by SSRF policy`);
        }
        if (bareHost.endsWith(".internal")) {
          throw new InkadeError("FORBIDDEN", `Target host "${bareHost}" is blocked by SSRF policy`);
        }
        if (ipaddr.isValid(bareHost)) {
          if (isCloudMetadataOrBlockedRangeIp(bareHost)) {
            throw new InkadeError("FORBIDDEN", `Blocked target IP "${bareHost}"`);
          }
          resolvedIps = [bareHost];
        } else {
          const lookedUp = await racePromiseWithSignal(transport.resolveDns(bareHost), effectiveSignal);
          if (lookedUp.length === 0) {
            throw new InkadeError("VALIDATION_ERROR", `Hostname "${bareHost}" resolved to no addresses`);
          }
          for (const ip of lookedUp) {
            if (isCloudMetadataOrBlockedRangeIp(ip)) {
              throw new InkadeError(
                "FORBIDDEN",
                `Target host "${bareHost}" resolved to blocked IP "${ip}"`,
              );
            }
          }
          resolvedIps = lookedUp.map(cleanIpLiteral);
        }
        targetUrl = url;
      }

      const res = await pinnedNodeFetchWithDeadline(
        targetUrl,
        resolvedIps,
        {
          ...init,
          signal: effectiveSignal,
          redirect: "manual",
        },
        deadline,
      );
      if (rejectRedirects && REDIRECT_STATUSES.has(res.status)) {
        await res.body?.cancel().catch((err: unknown) => {
          ignoreExpectedError(err, "stream_closed");
        });
        deadline.cleanup();
        throw new InkadeError("FORBIDDEN", `Redirect (${res.status}) blocked by SSRF policy`);
      }
      return res;
    } catch (err) {
      deadline.cleanup();
      throw err;
    }
  };
}

export interface ReadBytesWithLimitOptions {
  readonly signal?: AbortSignal | undefined;
}

export async function readBytesWithLimit(
  response: Response,
  maxBytes: number,
  options: ReadBytesWithLimitOptions = {},
): Promise<Uint8Array> {
  const ownedDeadline = responseDeadlines.get(response);
  if (ownedDeadline) {
    responseDeadlines.delete(response);
  }
  const signal =
    options.signal && ownedDeadline
      ? AbortSignal.any([options.signal, ownedDeadline.signal])
      : options.signal ?? ownedDeadline?.signal;
  try {
    if (signal?.aborted) throw abortReasonFromSignal(signal);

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
      const buf = new Uint8Array(await racePromiseWithSignal(response.arrayBuffer(), signal));
      if (signal?.aborted) throw abortReasonFromSignal(signal);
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
      if (signal?.aborted) throw abortReasonFromSignal(signal);
      const { done, value } = await readChunkWithSignal(reader, signal);
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch((err: unknown) => {
            ignoreExpectedError(err, "stream_closed");
          });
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
  } finally {
    ownedDeadline?.cleanup();
  }
}

async function readChunkWithSignal(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal | undefined,
): Promise<Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>> {
  if (!signal) return reader.read();
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          const reason = abortReasonFromSignal(signal);
          reject(reason);
          void reader.cancel(reason).catch(() => { /* best-effort cancel after abort */ });
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}
