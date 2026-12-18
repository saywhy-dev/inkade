/**
 * Zero-dependency, Zod-free controlled capture source constants, taxonomy descriptors,
 * URL/client normalizers, and metadata validation helpers shared across `@inkade/core`.
 */

export const MOBILE_CAPTURE_SOURCES = [
  "mobile_quick",
  "mobile_share",
  "mobile_voice",
  "mobile_photo",
  "mobile_file",
] as const;
export type MobileCaptureSource = (typeof MOBILE_CAPTURE_SOURCES)[number];

export const WEB_CAPTURE_SOURCES = ["web_clipper", "web_quick"] as const;
export const DESKTOP_CAPTURE_SOURCES = ["desktop_quick"] as const;
export const AUTOMATED_CAPTURE_SOURCES = ["rss", "webhook"] as const;

export const CAPTURE_SOURCES = [
  ...MOBILE_CAPTURE_SOURCES,
  ...WEB_CAPTURE_SOURCES,
  ...DESKTOP_CAPTURE_SOURCES,
  ...AUTOMATED_CAPTURE_SOURCES,
] as const;
export type CaptureSource = (typeof CAPTURE_SOURCES)[number];

export const CAPTURE_ORIGIN_GROUPS = ["mobile", "web", "desktop", "automated"] as const;
export type CaptureOriginGroup = (typeof CAPTURE_ORIGIN_GROUPS)[number];

export const CAPTURE_CLIENT_MAX_LENGTH = 120;
export const CAPTURE_ORIGIN_URL_MAX_LENGTH = 2048;

export const CAPTURE_SOURCE_META_KEYS = [
  "captureSource",
  "captureOriginUrl",
  "captureClient",
] as const;

export interface CaptureSourceDescriptor {
  readonly source: CaptureSource;
  readonly originGroup: CaptureOriginGroup;
  readonly isMobile: boolean;
  readonly supportsOriginUrl: boolean;
}

export const CAPTURE_SOURCE_ORIGIN_GROUP: Readonly<Record<CaptureSource, CaptureOriginGroup>> = {
  mobile_quick: "mobile",
  mobile_share: "mobile",
  mobile_voice: "mobile",
  mobile_photo: "mobile",
  mobile_file: "mobile",
  web_clipper: "web",
  web_quick: "web",
  desktop_quick: "desktop",
  rss: "automated",
  webhook: "automated",
};

export const CAPTURE_SOURCES_BY_ORIGIN_GROUP: Readonly<
  Record<CaptureOriginGroup, readonly CaptureSource[]>
> = {
  mobile: MOBILE_CAPTURE_SOURCES,
  web: WEB_CAPTURE_SOURCES,
  desktop: DESKTOP_CAPTURE_SOURCES,
  automated: AUTOMATED_CAPTURE_SOURCES,
};

export const CAPTURE_SOURCE_DESCRIPTORS: Readonly<
  Record<CaptureSource, CaptureSourceDescriptor>
> = {
  mobile_quick: {
    source: "mobile_quick",
    originGroup: "mobile",
    isMobile: true,
    supportsOriginUrl: true,
  },
  mobile_share: {
    source: "mobile_share",
    originGroup: "mobile",
    isMobile: true,
    supportsOriginUrl: true,
  },
  mobile_voice: {
    source: "mobile_voice",
    originGroup: "mobile",
    isMobile: true,
    supportsOriginUrl: false,
  },
  mobile_photo: {
    source: "mobile_photo",
    originGroup: "mobile",
    isMobile: true,
    supportsOriginUrl: false,
  },
  mobile_file: {
    source: "mobile_file",
    originGroup: "mobile",
    isMobile: true,
    supportsOriginUrl: true,
  },
  web_clipper: {
    source: "web_clipper",
    originGroup: "web",
    isMobile: false,
    supportsOriginUrl: true,
  },
  web_quick: {
    source: "web_quick",
    originGroup: "web",
    isMobile: false,
    supportsOriginUrl: true,
  },
  desktop_quick: {
    source: "desktop_quick",
    originGroup: "desktop",
    isMobile: false,
    supportsOriginUrl: true,
  },
  rss: {
    source: "rss",
    originGroup: "automated",
    isMobile: false,
    supportsOriginUrl: true,
  },
  webhook: {
    source: "webhook",
    originGroup: "automated",
    isMobile: false,
    supportsOriginUrl: true,
  },
};

export interface CaptureSourceMetadata {
  readonly captureSource: CaptureSource;
  readonly captureOriginUrl?: string | undefined;
  readonly captureClient?: string | undefined;
}

export interface CaptureOriginFilter {
  readonly captureSource?: CaptureSource | undefined;
  readonly captureOriginGroup?: CaptureOriginGroup | undefined;
}

export type CaptureSourceValidationResult =
  | { readonly ok: true; readonly metadata: CaptureSourceMetadata | null }
  | {
      readonly ok: false;
      readonly field: "root" | "captureSource" | "captureOriginUrl" | "captureClient";
      readonly message: string;
    };

const CAPTURE_SOURCE_SET = new Set<string>(CAPTURE_SOURCES);
const MOBILE_CAPTURE_SOURCE_SET = new Set<string>(MOBILE_CAPTURE_SOURCES);
const CAPTURE_ORIGIN_GROUP_SET = new Set<string>(CAPTURE_ORIGIN_GROUPS);
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007f]/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SAFE_HTTP_PREFIX_RE = /^https?:\/\//i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isCaptureSource(value: unknown): value is CaptureSource {
  return typeof value === "string" && CAPTURE_SOURCE_SET.has(value);
}

export function isMobileCaptureSource(value: unknown): value is MobileCaptureSource {
  return typeof value === "string" && MOBILE_CAPTURE_SOURCE_SET.has(value);
}

export function isCaptureOriginGroup(value: unknown): value is CaptureOriginGroup {
  return typeof value === "string" && CAPTURE_ORIGIN_GROUP_SET.has(value);
}

export function resolveCaptureOriginGroup(source: CaptureSource): CaptureOriginGroup {
  return CAPTURE_SOURCE_ORIGIN_GROUP[source];
}

export function resolveCaptureSourcesForGroup(
  group: CaptureOriginGroup,
): readonly CaptureSource[] {
  return CAPTURE_SOURCES_BY_ORIGIN_GROUP[group];
}

export function resolveCaptureSourceIntersection(
  filter: CaptureOriginFilter,
): readonly CaptureSource[] | null {
  if (!filter.captureSource && !filter.captureOriginGroup) return null;
  if (filter.captureSource && filter.captureOriginGroup) {
    return resolveCaptureOriginGroup(filter.captureSource) === filter.captureOriginGroup
      ? [filter.captureSource]
      : [];
  }
  if (filter.captureSource) return [filter.captureSource];
  return filter.captureOriginGroup ? resolveCaptureSourcesForGroup(filter.captureOriginGroup) : null;
}

function isValidPortSuffix(portSuffix: string): boolean {
  if (!portSuffix.startsWith(":")) return false;
  const digits = portSuffix.slice(1);
  if (!/^\d{1,5}$/.test(digits)) return false;
  return Number(digits) <= 65535;
}

function isValidIpv6HostPort(hostPort: string): boolean {
  const closeIdx = hostPort.indexOf("]");
  if (closeIdx <= 1) return false;
  const ipv6Body = hostPort.slice(1, closeIdx);
  if (!ipv6Body.includes(":") || !/^[0-9a-fA-F:.%]+$/.test(ipv6Body)) return false;
  const portSuffix = hostPort.slice(closeIdx + 1);
  return portSuffix.length === 0 || isValidPortSuffix(portSuffix);
}

function hasValidHttpAuthority(trimmed: string): boolean {
  const prefixMatch = SAFE_HTTP_PREFIX_RE.exec(trimmed);
  if (!prefixMatch) return false;
  const afterScheme = trimmed.slice(prefixMatch[0].length);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.length === 0 || authority.includes("\\")) return false;

  const atIdx = authority.lastIndexOf("@");
  const hostPort = atIdx === -1 ? authority : authority.slice(atIdx + 1);
  if (hostPort.length === 0) return false;
  if (hostPort.startsWith("[")) return isValidIpv6HostPort(hostPort);
  if (hostPort.includes("[") || hostPort.includes("]")) return false;

  const colonIdx = hostPort.indexOf(":");
  if (colonIdx === -1) return true;
  if (colonIdx === 0) return false;
  return isValidPortSuffix(hostPort.slice(colonIdx));
}

export function isSafeCaptureOriginUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > CAPTURE_ORIGIN_URL_MAX_LENGTH) return false;
  if (CONTROL_OR_SPACE_RE.test(trimmed)) return false;
  if (!hasValidHttpAuthority(trimmed)) return false;
  if (typeof URL !== "function") return true;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    return protocol === "http:" || protocol === "https:";
  } catch {
    // intentional-fallback: invalid URL syntax fails closed without throwing on RN polyfills
    return false;
  }
}

export function isValidCaptureClient(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > CAPTURE_CLIENT_MAX_LENGTH) return false;
  return !CONTROL_CHAR_RE.test(trimmed);
}

export function hasControlledCaptureSourceKeys(
  sourceMeta: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  if (!sourceMeta) return false;
  return (
    sourceMeta.captureSource !== undefined ||
    sourceMeta.captureOriginUrl !== undefined ||
    sourceMeta.captureClient !== undefined
  );
}

function validateCaptureOriginUrlField(
  rawUrl: unknown,
): { readonly ok: true; readonly url?: string | undefined } | { readonly ok: false; readonly message: string } {
  if (rawUrl === undefined || rawUrl === null) return { ok: true };
  if (typeof rawUrl !== "string") {
    return { ok: false, message: "captureOriginUrl must be a string" };
  }
  const trimmed = rawUrl.trim();
  if (!isSafeCaptureOriginUrl(trimmed)) {
    return {
      ok: false,
      message: "captureOriginUrl must be an http:// or https:// URL within 2048 characters",
    };
  }
  return { ok: true, url: trimmed };
}

function validateCaptureClientField(
  rawClient: unknown,
): { readonly ok: true; readonly client?: string | undefined } | { readonly ok: false; readonly message: string } {
  if (rawClient === undefined || rawClient === null) return { ok: true };
  if (typeof rawClient !== "string") {
    return { ok: false, message: "captureClient must be a string" };
  }
  const trimmed = rawClient.trim();
  if (!isValidCaptureClient(trimmed)) {
    return {
      ok: false,
      message: `captureClient must be 1-${CAPTURE_CLIENT_MAX_LENGTH} non-control characters`,
    };
  }
  return { ok: true, client: trimmed };
}

/**
 * Validates controlled capture-source fields on `sourceMeta`. Records without
 * `captureSource`, `captureOriginUrl`, or `captureClient` pass with `metadata: null`
 * so legacy clip/feed metadata remains valid.
 */
export function validateControlledCaptureSourceMetaRecord(
  sourceMeta: unknown,
): CaptureSourceValidationResult {
  if (sourceMeta === null || sourceMeta === undefined) {
    return { ok: true, metadata: null };
  }
  if (!isPlainRecord(sourceMeta)) {
    return { ok: false, field: "root", message: "sourceMeta must be a plain object" };
  }
  if (!hasControlledCaptureSourceKeys(sourceMeta)) {
    return { ok: true, metadata: null };
  }
  const rawSource = sourceMeta.captureSource;
  if (!isCaptureSource(rawSource)) {
    return {
      ok: false,
      field: "captureSource",
      message: `captureSource must be one of: ${CAPTURE_SOURCES.join(", ")}`,
    };
  }
  const urlCheck = validateCaptureOriginUrlField(sourceMeta.captureOriginUrl);
  if (!urlCheck.ok) {
    return { ok: false, field: "captureOriginUrl", message: urlCheck.message };
  }
  const clientCheck = validateCaptureClientField(sourceMeta.captureClient);
  if (!clientCheck.ok) {
    return { ok: false, field: "captureClient", message: clientCheck.message };
  }
  return {
    ok: true,
    metadata: {
      captureSource: rawSource,
      ...(urlCheck.url !== undefined ? { captureOriginUrl: urlCheck.url } : {}),
      ...(clientCheck.client !== undefined ? { captureClient: clientCheck.client } : {}),
    },
  };
}

/**
 * Returns a normalized shallow copy of `sourceMeta` with trimmed controlled capture fields,
 * omitting `null`/`undefined` controlled keys cleanly. Throws if controlled capture fields are invalid.
 */
export function normalizeControlledSourceMetaRecord(
  sourceMeta: Readonly<Record<string, unknown>> | null | undefined,
): Record<string, unknown> | null {
  if (sourceMeta === null || sourceMeta === undefined) return null;
  const check = validateControlledCaptureSourceMetaRecord(sourceMeta);
  if (!check.ok) {
    throw new Error(check.message);
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(sourceMeta)) {
    if (key === "captureSource" || key === "captureOriginUrl" || key === "captureClient") {
      continue;
    }
    out[key] = value;
  }
  if (check.metadata) {
    out.captureSource = check.metadata.captureSource;
    if (check.metadata.captureOriginUrl !== undefined) {
      out.captureOriginUrl = check.metadata.captureOriginUrl;
    }
    if (check.metadata.captureClient !== undefined) {
      out.captureClient = check.metadata.captureClient;
    }
  }
  return out;
}

export function buildCaptureSourceMeta(
  metadata: CaptureSourceMetadata,
  baseMeta?: Readonly<Record<string, unknown>> | null,
): Record<string, unknown> {
  const normalized = normalizeControlledSourceMetaRecord({
    ...(baseMeta ?? {}),
    captureSource: metadata.captureSource,
    ...(metadata.captureOriginUrl !== undefined
      ? { captureOriginUrl: metadata.captureOriginUrl }
      : {}),
    ...(metadata.captureClient !== undefined ? { captureClient: metadata.captureClient } : {}),
  });
  return normalized ?? { captureSource: metadata.captureSource };
}

export function extractCaptureSourceMeta(
  sourceMeta: Readonly<Record<string, unknown>> | null | undefined,
  fallbackSourceUrl?: string | null,
): CaptureSourceMetadata | null {
  const check = validateControlledCaptureSourceMetaRecord(sourceMeta);
  if (!check.ok || !check.metadata) return null;
  if (check.metadata.captureOriginUrl !== undefined) {
    return check.metadata;
  }
  const fallbackTrimmed = typeof fallbackSourceUrl === "string" ? fallbackSourceUrl.trim() : "";
  if (isSafeCaptureOriginUrl(fallbackTrimmed)) {
    return {
      ...check.metadata,
      captureOriginUrl: fallbackTrimmed,
    };
  }
  return check.metadata;
}

export function hasMobileCaptureSource(
  sourceMeta: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  const meta = extractCaptureSourceMeta(sourceMeta);
  return meta !== null && isMobileCaptureSource(meta.captureSource);
}

export function matchesCaptureOriginFilter(
  sourceMeta: Readonly<Record<string, unknown>> | null | undefined,
  filter: CaptureOriginFilter,
): boolean {
  if (!filter.captureSource && !filter.captureOriginGroup) return true;
  const meta = extractCaptureSourceMeta(sourceMeta);
  if (!meta) return false;
  if (filter.captureSource && meta.captureSource !== filter.captureSource) {
    return false;
  }
  if (
    filter.captureOriginGroup &&
    resolveCaptureOriginGroup(meta.captureSource) !== filter.captureOriginGroup
  ) {
    return false;
  }
  return true;
}
