import { ignoreExpectedError } from "./errors.ts";
import { isCustomEntityType, type CustomEntityType } from "./open-objects/custom-entity-type-pure.ts";
import {
  PROTOCOL_LITE_ENTITY_TYPES,
  type ProtocolLiteEntityType,
} from "./protocol-lite.ts";

/**
 * Pure, zero-IO, zero-dependency local persistence codecs shared by worker bundles,
 * sync-engine, SDK, web, and mobile hosts.
 */

export type LocalOpenEntityType =
  | ProtocolLiteEntityType
  | "entity_property_index"
  | CustomEntityType;

export function isPlainRecordPure(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyStringPure(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function isNonNegSafeIntPure(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isFiniteNumberPure(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isNullableStringPure(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function isNullableFiniteNumberPure(value: unknown): value is number | null {
  return value === null || isFiniteNumberPure(value);
}

export function isNullableNonNegSafeIntPure(value: unknown): value is number | null {
  return value === null || isNonNegSafeIntPure(value);
}

export function isOpenEntityTypePure(value: unknown): value is LocalOpenEntityType {
  if (typeof value !== "string") return false;
  return (
    PROTOCOL_LITE_ENTITY_TYPES.is(value) ||
    value === "entity_property_index" ||
    isCustomEntityType(value)
  );
}

const LOCAL_FENCE_REASON_VALUES = [
  "token_revoked",
  "session_revoked",
  "permission_revoked",
  "user_confirmed",
  "identity_switch",
] as const;
export type LocalFenceReason = (typeof LOCAL_FENCE_REASON_VALUES)[number];
const LOCAL_FENCE_REASON_SET: ReadonlySet<string> = new Set(LOCAL_FENCE_REASON_VALUES);

function isLocalFenceReason(value: unknown): value is LocalFenceReason {
  return typeof value === "string" && LOCAL_FENCE_REASON_SET.has(value);
}

const LOCAL_DRAFT_PROVENANCE_ORIGIN_VALUES = [
  "local_standalone",
  "server_replica_edit",
  "server_readonly_replica",
  "cached_attachment",
  "credential",
] as const;
export type LocalDraftProvenanceOrigin = (typeof LOCAL_DRAFT_PROVENANCE_ORIGIN_VALUES)[number];
const LOCAL_DRAFT_PROVENANCE_ORIGIN_SET: ReadonlySet<string> = new Set(
  LOCAL_DRAFT_PROVENANCE_ORIGIN_VALUES,
);

function isLocalDraftProvenanceOrigin(value: unknown): value is LocalDraftProvenanceOrigin {
  return typeof value === "string" && LOCAL_DRAFT_PROVENANCE_ORIGIN_SET.has(value);
}

export type LocalCodecParseFailureReason =
  | "invalid_json"
  | "invalid_shape"
  | "missing_field"
  | "invalid_field"
  | "unknown_reason"
  | "doc_id_mismatch";

export type LocalCodecParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly reason: LocalCodecParseFailureReason;
      readonly detail: string;
    };

export interface ParsedPersistedGenerationFence {
  readonly generation: number;
  readonly endpoint: string;
  readonly accountId: string;
  readonly sessionId: string;
  readonly ownerKey: string;
  readonly reason: LocalFenceReason;
  readonly retryPending: boolean;
  readonly quarantinedNamespaces: readonly string[];
  readonly fencedAt?: string | undefined;
  readonly localError?: string | undefined;
}

export interface ParsedMobileCrashDraftEnvelope {
  readonly docId: string;
  readonly baseVersion: number;
  readonly markdown: string;
  readonly updatedAt: number;
  readonly title?: string | undefined;
  readonly origin?: LocalDraftProvenanceOrigin | undefined;
  readonly derivedFromServerReplica?: boolean | undefined;
  readonly serverEntityId?: string | null | undefined;
  readonly spaceId?: string | undefined;
  readonly ownerKey?: string | undefined;
  readonly revision?: number | undefined;
  readonly namespace?: string | undefined;
  readonly savedAt?: string | undefined;
}

function fail<T>(
  reason: LocalCodecParseFailureReason,
  detail: string,
): LocalCodecParseResult<T> {
  return { ok: false, reason, detail };
}

function parseJsonPlainObject(
  raw: string,
  label: string,
): LocalCodecParseResult<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return fail("invalid_json", `${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isPlainRecordPure(parsed)) {
    return fail("invalid_shape", `${label}: expected JSON object`);
  }
  return { ok: true, value: parsed };
}

/**
 * Parses a persisted generation fence without silently coercing unknown `reason` values
 * or returning `null` on corrupt JSON (callers must fail closed and retain raw diagnostics).
 */
export function parsePersistedGenerationFence(
  raw: string | null,
): LocalCodecParseResult<ParsedPersistedGenerationFence> | null {
  if (raw === null || raw.length === 0) return null;
  const objRes = parseJsonPlainObject(raw, "generation fence");
  if (!objRes.ok) return objRes;
  const rec = objRes.value;

  if (
    !isFiniteNumberPure(rec.generation) ||
    typeof rec.endpoint !== "string" ||
    typeof rec.accountId !== "string" ||
    typeof rec.sessionId !== "string" ||
    typeof rec.ownerKey !== "string"
  ) {
    return fail("invalid_field", "generation fence missing or invalid required identity fields");
  }

  if (!isLocalFenceReason(rec.reason)) {
    return fail(
      "unknown_reason",
      `generation fence has unrecognized reason: ${String(rec.reason)}`,
    );
  }

  const quarantinedNamespaces = Array.isArray(rec.quarantinedNamespaces)
    ? rec.quarantinedNamespaces.filter((ns): ns is string => isNonEmptyStringPure(ns))
    : [];

  return {
    ok: true,
    value: {
      generation: rec.generation,
      endpoint: rec.endpoint,
      accountId: rec.accountId,
      sessionId: rec.sessionId,
      ownerKey: rec.ownerKey,
      reason: rec.reason,
      retryPending: rec.retryPending === true,
      quarantinedNamespaces,
      ...(typeof rec.fencedAt === "string" ? { fencedAt: rec.fencedAt } : {}),
      ...(typeof rec.localError === "string" ? { localError: rec.localError } : {}),
    },
  };
}

function readOptionalCrashDraftExtras(
  rec: Readonly<Record<string, unknown>>,
): Omit<ParsedMobileCrashDraftEnvelope, "docId" | "baseVersion" | "markdown" | "updatedAt"> {
  return {
    ...(typeof rec.title === "string" ? { title: rec.title } : {}),
    ...(isLocalDraftProvenanceOrigin(rec.origin) ? { origin: rec.origin } : {}),
    ...(typeof rec.derivedFromServerReplica === "boolean"
      ? { derivedFromServerReplica: rec.derivedFromServerReplica }
      : {}),
    ...(typeof rec.serverEntityId === "string" || rec.serverEntityId === null
      ? { serverEntityId: rec.serverEntityId }
      : {}),
    ...(typeof rec.spaceId === "string" ? { spaceId: rec.spaceId } : {}),
    ...(typeof rec.ownerKey === "string" ? { ownerKey: rec.ownerKey } : {}),
    ...(isFiniteNumberPure(rec.revision) ? { revision: rec.revision } : {}),
    ...(typeof rec.namespace === "string" ? { namespace: rec.namespace } : {}),
    ...(typeof rec.savedAt === "string" ? { savedAt: rec.savedAt } : {}),
  };
}

/**
 * Parses both minimal 4-field legacy mobile crash drafts and extended safety envelopes.
 * Never mutates storage; callers must keep corrupt entries intact for recovery/export.
 */
export function parseMobileCrashDraftEnvelope(
  raw: string | null,
  expectedDocId?: string,
): LocalCodecParseResult<ParsedMobileCrashDraftEnvelope> | null {
  if (raw === null || raw.length === 0) return null;
  const objRes = parseJsonPlainObject(raw, "mobile crash draft");
  if (!objRes.ok) return objRes;
  const rec = objRes.value;

  if (!isNonEmptyStringPure(rec.docId)) {
    return fail("missing_field", "mobile crash draft missing docId");
  }
  if (expectedDocId !== undefined && rec.docId !== expectedDocId) {
    return fail("doc_id_mismatch", `mobile crash draft docId mismatch (${rec.docId} !== ${expectedDocId})`);
  }
  if (
    !isFiniteNumberPure(rec.baseVersion) ||
    rec.baseVersion < 0 ||
    typeof rec.markdown !== "string" ||
    !isFiniteNumberPure(rec.updatedAt) ||
    rec.updatedAt <= 0
  ) {
    return fail("invalid_field", "mobile crash draft has invalid baseVersion, markdown, or updatedAt");
  }

  return {
    ok: true,
    value: {
      docId: rec.docId,
      baseVersion: Math.floor(rec.baseVersion),
      markdown: rec.markdown,
      updatedAt: Math.floor(rec.updatedAt),
      ...readOptionalCrashDraftExtras(rec),
    },
  };
}
