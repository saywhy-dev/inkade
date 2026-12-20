import { InkadeError } from "../errors.ts";
import { sha256Hex } from "../sync/hash.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const BOUND_CURSOR_MAX_LENGTH = 1024;
const BOUND_CURSOR_VERSION = 2;
const BOUND_CURSOR_FINGERPRINT_HEX_LENGTH = 16;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const BOUND_CURSOR_KEYS = new Set(["v", "domain", "fingerprint", "watermark", "sort", "key"]);
const SORT_ENTRY_KEYS = new Set(["field", "dir"]);

export const BOUND_CURSOR_DOMAINS = /*#__PURE__*/ defineLiteralSet([
  "search_fts",
  "documents",
  "entities_query",
  "revisions",
  "outline_search",
  "tasks",
]);
export type BoundCursorDomain = (typeof BOUND_CURSOR_DOMAINS.values)[number];
const BOUND_CURSOR_DOMAIN_SET: ReadonlySet<string> = new Set(BOUND_CURSOR_DOMAINS.values);

export type BoundCursorKeyPrimitive = string | number | boolean | null;

export interface BoundCursorSortEntry {
  readonly field: string;
  readonly dir: "asc" | "desc";
}

export interface BoundCursorPayload {
  readonly v: typeof BOUND_CURSOR_VERSION;
  readonly domain: BoundCursorDomain;
  readonly fingerprint: string;
  readonly watermark?: string | number | undefined;
  readonly sort: readonly BoundCursorSortEntry[];
  readonly key: readonly BoundCursorKeyPrimitive[];
}

export interface BoundCursorScopeInput {
  readonly workspaceId: string;
  readonly spaceIds?: readonly string[] | undefined;
  readonly allowedEntityTypes?: readonly string[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly allowedTrustTiers?: readonly string[] | undefined;
  readonly includeSystem?: boolean | undefined;
}

export interface DecodeBoundCursorExpectation {
  readonly domain: BoundCursorDomain;
  readonly fingerprint: string;
  readonly sort?: readonly BoundCursorSortEntry[] | undefined;
  readonly keyLength?: number | undefined;
  /** Allows online server-scoped cursors to be consumed by local replica projections when domain/sort/key match. */
  readonly allowForeignFingerprint?: boolean | undefined;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }
    return sorted;
  }
  return typeof value === "symbol" || typeof value === "bigint" || typeof value === "function"
    ? value.toString()
    : null;
}

function normalizeUniqueSorted(values: readonly string[] | undefined, lowercase = false): string[] | null {
  if (values === undefined) return null;
  const set = new Set<string>();
  for (const item of values) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    set.add(lowercase ? trimmed.toLowerCase() : trimmed);
  }
  return [...set].sort();
}

function encodeUtf8Base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeUtf8Base64Url(raw: string): string {
  if (!raw || !BASE64URL_PATTERN.test(raw)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor encoding");
  }
  const remainder = raw.length % 4;
  if (remainder === 1) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor length");
  }
  const padded = `${raw.replace(/-/g, "+").replace(/_/g, "/")}${"=".repeat((4 - remainder) % 4)}`;
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor base64");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor UTF-8");
  }
}

export function computeBoundCursorFingerprint(value: unknown): string {
  return sha256Hex(JSON.stringify(canonicalizeValue(value))).slice(0, BOUND_CURSOR_FINGERPRINT_HEX_LENGTH);
}

export function computeBoundCursorScopeHash(scope: BoundCursorScopeInput): string {
  return computeBoundCursorFingerprint({
    workspaceId: scope.workspaceId,
    spaceIds: normalizeUniqueSorted(scope.spaceIds),
    allowedEntityTypes: normalizeUniqueSorted(scope.allowedEntityTypes),
    tagAllowlist: normalizeUniqueSorted(scope.tagAllowlist, true),
    allowedTrustTiers: normalizeUniqueSorted(scope.allowedTrustTiers),
    includeSystem: scope.includeSystem === true,
  });
}

export function computeDocumentListFingerprint(input: {
  readonly scopeHash: string;
  readonly spaceId?: string | undefined;
  readonly kind?: string | undefined;
  readonly tag?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly trashedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly captureSource?: string | undefined;
  readonly captureOriginGroup?: string | undefined;
  readonly query?: string | undefined;
  readonly sort?: readonly BoundCursorSortEntry[] | undefined;
}): string {
  const defaultSort: readonly BoundCursorSortEntry[] = input.trashedOnly
    ? [{ field: "trashed_at", dir: "desc" }, { field: "id", dir: "asc" }]
    : [{ field: "pinned", dir: "desc" }, { field: "updated_at", dir: "desc" }, { field: "id", dir: "asc" }];
  return computeBoundCursorFingerprint({
    domain: "documents",
    scopeHash: input.scopeHash,
    spaceId: input.spaceId,
    kind: input.kind,
    tag: input.tag?.trim().toLowerCase(),
    tags: normalizeUniqueSorted(input.tags, true),
    pinnedOnly: input.pinnedOnly === true,
    includeTrashed: input.includeTrashed === true,
    trashedOnly: input.trashedOnly === true,
    unreadOnly: input.unreadOnly === true,
    captureSource: input.captureSource,
    captureOriginGroup: input.captureOriginGroup,
    query: input.query?.trim().toLowerCase(),
    sort: input.sort ?? defaultSort,
  });
}

export function computeSearchFtsFingerprint(input: {
  readonly query: string;
  readonly scopeHash: string;
  readonly spaceId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly entityType?: string | undefined;
  readonly entitySubtype?: string | undefined;
  readonly entitySubtypes?: readonly string[] | undefined;
  readonly tag?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly allowedTrustTiers?: readonly string[] | undefined;
}): string {
  return computeBoundCursorFingerprint({
    domain: "search_fts",
    q: input.query.trim().toLowerCase(),
    scopeHash: input.scopeHash,
    spaceId: input.spaceId,
    projectId: input.projectId,
    entityType: input.entityType,
    entitySubtype: input.entitySubtype,
    entitySubtypes: normalizeUniqueSorted(input.entitySubtypes),
    tag: input.tag?.trim().toLowerCase(),
    tags: normalizeUniqueSorted(input.tags, true),
    allowedTrustTiers: normalizeUniqueSorted(input.allowedTrustTiers),
    sort: [{ field: "rank", dir: "asc" }, { field: "entity_key", dir: "asc" }],
  });
}

function isKeyPrimitive(value: unknown): value is BoundCursorKeyPrimitive {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  return typeof value === "number" && Number.isFinite(value);
}

function isValidSortEntry(value: unknown): value is BoundCursorSortEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!SORT_ENTRY_KEYS.has(key)) return false;
  }
  return (
    typeof record.field === "string" &&
    record.field.length > 0 &&
    (record.dir === "asc" || record.dir === "desc")
  );
}

function sortsEqual(
  actual: readonly BoundCursorSortEntry[],
  expected: readonly BoundCursorSortEntry[],
): boolean {
  if (actual.length !== expected.length) return false;
  return actual.every(
    (entry, index) => entry.field === expected[index]?.field && entry.dir === expected[index]?.dir,
  );
}

export function encodeBoundCursor(payload: Omit<BoundCursorPayload, "v">): string {
  const fullPayload: BoundCursorPayload = {
    v: BOUND_CURSOR_VERSION,
    domain: payload.domain,
    fingerprint: payload.fingerprint,
    ...(payload.watermark !== undefined ? { watermark: payload.watermark } : {}),
    sort: payload.sort,
    key: payload.key,
  };
  const encoded = encodeUtf8Base64Url(JSON.stringify(fullPayload));
  if (encoded.length > BOUND_CURSOR_MAX_LENGTH) {
    throw new InkadeError("VALIDATION_ERROR", "Encoded pagination cursor exceeds maximum length");
  }
  return encoded;
}

export function decodeBoundCursor(
  raw: string,
  expected: DecodeBoundCursorExpectation,
): BoundCursorPayload {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > BOUND_CURSOR_MAX_LENGTH) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor");
  }
  const text = decodeUtf8Base64Url(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor payload");
  }
  const record = parsed as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!BOUND_CURSOR_KEYS.has(key)) {
      throw new InkadeError("VALIDATION_ERROR", "Unexpected field in pagination cursor");
    }
  }
  if (record.v !== BOUND_CURSOR_VERSION) {
    throw new InkadeError("VALIDATION_ERROR", "Unsupported pagination cursor version");
  }
  if (typeof record.domain !== "string" || !BOUND_CURSOR_DOMAIN_SET.has(record.domain)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor domain");
  }
  if (record.domain !== expected.domain) {
    throw new InkadeError("VALIDATION_ERROR", "Pagination cursor domain mismatch");
  }
  if (expected.allowForeignFingerprint) {
    if (typeof record.fingerprint !== "string" || !/^[0-9a-f]{16}$/.test(record.fingerprint)) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor fingerprint");
    }
  } else if (typeof record.fingerprint !== "string" || record.fingerprint !== expected.fingerprint) {
    throw new InkadeError("VALIDATION_ERROR", "Pagination cursor does not match current query");
  }
  if (
    record.watermark !== undefined &&
    typeof record.watermark !== "string" &&
    !(typeof record.watermark === "number" && Number.isFinite(record.watermark))
  ) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor watermark");
  }
  if (!Array.isArray(record.sort) || record.sort.length === 0 || !record.sort.every(isValidSortEntry)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor sort");
  }
  if (expected.sort && !sortsEqual(record.sort, expected.sort)) {
    throw new InkadeError("VALIDATION_ERROR", "Pagination cursor sort mismatch");
  }
  if (!Array.isArray(record.key) || record.key.length === 0 || !record.key.every(isKeyPrimitive)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid pagination cursor key");
  }
  if (expected.keyLength !== undefined && record.key.length !== expected.keyLength) {
    throw new InkadeError("VALIDATION_ERROR", "Pagination cursor key length mismatch");
  }
  return {
    v: BOUND_CURSOR_VERSION,
    domain: record.domain,
    fingerprint: record.fingerprint,
    ...(record.watermark !== undefined ? { watermark: record.watermark } : {}),
    sort: record.sort,
    key: record.key,
  };
}
