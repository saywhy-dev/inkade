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

export interface PersistedGenerationFenceRecord
  extends Omit<ParsedPersistedGenerationFence, "fencedAt"> {
  readonly fencedAt: string;
}

/**
 * Normalizes a parsed persisted generation fence into its concrete record shape,
 * defaulting a missing `fencedAt` timestamp to `nowIso` (or the current ISO timestamp).
 */
export function toPersistedGenerationFence(
  parsed: ParsedPersistedGenerationFence,
  nowIso?: string,
): PersistedGenerationFenceRecord {
  return {
    generation: parsed.generation,
    endpoint: parsed.endpoint,
    accountId: parsed.accountId,
    sessionId: parsed.sessionId,
    ownerKey: parsed.ownerKey,
    reason: parsed.reason,
    retryPending: parsed.retryPending,
    quarantinedNamespaces: [...parsed.quarantinedNamespaces],
    fencedAt: parsed.fencedAt ?? nowIso ?? new Date().toISOString(),
    ...(parsed.localError !== undefined ? { localError: parsed.localError } : {}),
  };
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

export const STORAGE_MIGRATION_RECORD_SCHEMA_VERSION = 1 as const;

const STORAGE_MIGRATION_SURFACE_VALUES = [
  "web",
  "mobile",
  "sync_engine",
  "desktop",
  "clipper",
] as const;
export type StorageMigrationSurface = (typeof STORAGE_MIGRATION_SURFACE_VALUES)[number];

const STORAGE_MIGRATION_PHASE_VALUES = [
  "preparing",
  "copying",
  "reconciling",
  "committed",
  "verified",
  "completed",
  "aborted",
] as const;
export type StorageMigrationPhase = (typeof STORAGE_MIGRATION_PHASE_VALUES)[number];

const FORBIDDEN_CHECKSUM_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export interface StorageMigrationCounts {
  readonly outbox: number;
  readonly deadLetters: number;
  readonly pendingBlobs: number;
  readonly aliases: number;
  readonly drafts: number;
}

export interface StorageMigrationRecord {
  readonly schemaVersion: typeof STORAGE_MIGRATION_RECORD_SCHEMA_VERSION;
  readonly surface: StorageMigrationSurface;
  readonly fromStorageVersion: number;
  readonly toStorageVersion: number;
  readonly fromNamespace: string;
  readonly toNamespace: string;
  readonly phase: StorageMigrationPhase;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly committedAt: string | null;
  readonly completedAt: string | null;
  readonly checksums: Readonly<Record<string, string>>;
  readonly counts: StorageMigrationCounts;
  readonly clientIdHash: string | null;
  readonly lastError: string | null;
}

function readRequiredNonEmptyString(
  rec: Readonly<Record<string, unknown>>,
  key: string,
): LocalCodecParseResult<string> {
  const value = rec[key];
  if (value === undefined) return fail("missing_field", `storage migration record missing ${key}`);
  if (!isNonEmptyStringPure(value) || value.trim().length === 0) {
    return fail("invalid_field", `storage migration record ${key} must be a non-empty string`);
  }
  return { ok: true, value };
}

function readRequiredNullableString(
  rec: Readonly<Record<string, unknown>>,
  key: string,
): LocalCodecParseResult<string | null> {
  const value = rec[key];
  if (value === undefined) return fail("missing_field", `storage migration record missing ${key}`);
  if (!isNullableStringPure(value)) {
    return fail("invalid_field", `storage migration record ${key} must be a string or null`);
  }
  if (value !== null && value.trim().length === 0) {
    return fail(
      "invalid_field",
      `storage migration record ${key} must be a non-empty string or null`,
    );
  }
  return { ok: true, value };
}

function parseStorageMigrationChecksums(
  raw: unknown,
): LocalCodecParseResult<Readonly<Record<string, string>>> {
  if (raw === undefined) return fail("missing_field", "storage migration record missing checksums");
  if (!isPlainRecordPure(raw)) {
    return fail("invalid_field", "storage migration record checksums must be a JSON object");
  }
  const checksums: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key.trim().length === 0) {
      return fail("invalid_field", "storage migration record checksum key must be non-empty");
    }
    if (FORBIDDEN_CHECKSUM_KEYS.has(key)) {
      return fail("invalid_field", `storage migration record checksum key is forbidden: ${key}`);
    }
    if (typeof value !== "string" || value.trim().length === 0) {
      return fail(
        "invalid_field",
        `storage migration record checksum "${key}" must be a non-empty string`,
      );
    }
    checksums[key] = value;
  }
  return { ok: true, value: checksums };
}

function readRequiredNonNegSafeInt(
  rec: Readonly<Record<string, unknown>>,
  key: string,
  label: string,
): LocalCodecParseResult<number> {
  const value = rec[key];
  if (value === undefined) return fail("missing_field", `${label} missing ${key}`);
  if (!isNonNegSafeIntPure(value)) {
    return fail("invalid_field", `${label}.${key} must be a non-negative integer`);
  }
  return { ok: true, value };
}

function parseStorageMigrationCounts(
  raw: unknown,
): LocalCodecParseResult<StorageMigrationCounts> {
  if (raw === undefined) return fail("missing_field", "storage migration record missing counts");
  if (!isPlainRecordPure(raw)) {
    return fail("invalid_field", "storage migration record counts must be a JSON object");
  }
  const label = "storage migration record counts";
  const outbox = readRequiredNonNegSafeInt(raw, "outbox", label);
  if (!outbox.ok) return outbox;
  const deadLetters = readRequiredNonNegSafeInt(raw, "deadLetters", label);
  if (!deadLetters.ok) return deadLetters;
  const pendingBlobs = readRequiredNonNegSafeInt(raw, "pendingBlobs", label);
  if (!pendingBlobs.ok) return pendingBlobs;
  const aliases = readRequiredNonNegSafeInt(raw, "aliases", label);
  if (!aliases.ok) return aliases;
  const drafts = readRequiredNonNegSafeInt(raw, "drafts", label);
  if (!drafts.ok) return drafts;
  return {
    ok: true,
    value: {
      outbox: outbox.value,
      deadLetters: deadLetters.value,
      pendingBlobs: pendingBlobs.value,
      aliases: aliases.value,
      drafts: drafts.value,
    },
  };
}

function parseStorageMigrationSurface(raw: unknown): StorageMigrationSurface | null {
  if (typeof raw !== "string") return null;
  for (const candidate of STORAGE_MIGRATION_SURFACE_VALUES) {
    if (candidate === raw) return candidate;
  }
  return null;
}

function parseStorageMigrationPhase(raw: unknown): StorageMigrationPhase | null {
  if (typeof raw !== "string") return null;
  for (const candidate of STORAGE_MIGRATION_PHASE_VALUES) {
    if (candidate === raw) return candidate;
  }
  return null;
}

function parseStorageMigrationHeader(
  rec: Readonly<Record<string, unknown>>,
): LocalCodecParseResult<{
  readonly schemaVersion: typeof STORAGE_MIGRATION_RECORD_SCHEMA_VERSION;
  readonly surface: StorageMigrationSurface;
  readonly phase: StorageMigrationPhase;
  readonly fromStorageVersion: number;
  readonly toStorageVersion: number;
}> {
  if (rec.schemaVersion !== STORAGE_MIGRATION_RECORD_SCHEMA_VERSION) {
    return fail("invalid_field", `storage migration record has unsupported schemaVersion: ${String(rec.schemaVersion)}`);
  }
  const surface = parseStorageMigrationSurface(rec.surface);
  if (surface === null) {
    return fail("invalid_field", `storage migration record has invalid surface: ${String(rec.surface)}`);
  }
  const phase = parseStorageMigrationPhase(rec.phase);
  if (phase === null) {
    return fail("invalid_field", `storage migration record has invalid phase: ${String(rec.phase)}`);
  }
  if (!isNonNegSafeIntPure(rec.fromStorageVersion) || !isNonNegSafeIntPure(rec.toStorageVersion)) {
    return fail("invalid_field", "storage migration record versions must be non-negative integers");
  }
  if (rec.fromStorageVersion >= rec.toStorageVersion) {
    return fail(
      "invalid_field",
      `storage migration record requires fromStorageVersion < toStorageVersion (${rec.fromStorageVersion} >= ${rec.toStorageVersion})`,
    );
  }
  return {
    ok: true,
    value: {
      schemaVersion: STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
      surface,
      phase,
      fromStorageVersion: rec.fromStorageVersion,
      toStorageVersion: rec.toStorageVersion,
    },
  };
}

function validateStorageMigrationPhaseTimestamps(
  phase: StorageMigrationPhase,
  committedAt: string | null,
  completedAt: string | null,
): LocalCodecParseResult<true> {
  if (phase === "committed" || phase === "verified") {
    if (committedAt === null || completedAt !== null) {
      return fail(
        "invalid_field",
        `storage migration record phase "${phase}" requires committedAt !== null and completedAt === null`,
      );
    }
    return { ok: true, value: true };
  }
  if (phase === "completed") {
    if (committedAt === null || completedAt === null) {
      return fail(
        "invalid_field",
        'storage migration record phase "completed" requires committedAt !== null and completedAt !== null',
      );
    }
    return { ok: true, value: true };
  }
  if (committedAt !== null || completedAt !== null) {
    return fail(
      "invalid_field",
      `storage migration record phase "${phase}" requires committedAt === null and completedAt === null`,
    );
  }
  return { ok: true, value: true };
}

/**
 * Pure, zero-Zod validator for persisted one-way storage migration records shared by Web, Mobile,
 * sync-engine, Desktop, and Clipper. Callers must fail closed on `{ ok: false }`.
 */
export function parseStorageMigrationRecord(
  raw: string | null,
): LocalCodecParseResult<StorageMigrationRecord> | null {
  if (raw === null || raw.length === 0) return null;
  const objRes = parseJsonPlainObject(raw, "storage migration record");
  if (!objRes.ok) return objRes;
  const rec = objRes.value;

  const headerRes = parseStorageMigrationHeader(rec);
  if (!headerRes.ok) return headerRes;
  const fromNamespace = readRequiredNonEmptyString(rec, "fromNamespace");
  if (!fromNamespace.ok) return fromNamespace;
  const toNamespace = readRequiredNonEmptyString(rec, "toNamespace");
  if (!toNamespace.ok) return toNamespace;
  const startedAt = readRequiredNonEmptyString(rec, "startedAt");
  if (!startedAt.ok) return startedAt;
  const updatedAt = readRequiredNonEmptyString(rec, "updatedAt");
  if (!updatedAt.ok) return updatedAt;
  const committedAt = readRequiredNullableString(rec, "committedAt");
  if (!committedAt.ok) return committedAt;
  const completedAt = readRequiredNullableString(rec, "completedAt");
  if (!completedAt.ok) return completedAt;
  const phaseTimestamps = validateStorageMigrationPhaseTimestamps(
    headerRes.value.phase,
    committedAt.value,
    completedAt.value,
  );
  if (!phaseTimestamps.ok) return phaseTimestamps;
  const clientIdHash = readRequiredNullableString(rec, "clientIdHash");
  if (!clientIdHash.ok) return clientIdHash;
  const lastError = readRequiredNullableString(rec, "lastError");
  if (!lastError.ok) return lastError;
  const checksums = parseStorageMigrationChecksums(rec.checksums);
  if (!checksums.ok) return checksums;
  const counts = parseStorageMigrationCounts(rec.counts);
  if (!counts.ok) return counts;

  return {
    ok: true,
    value: {
      ...headerRes.value,
      fromNamespace: fromNamespace.value,
      toNamespace: toNamespace.value,
      startedAt: startedAt.value,
      updatedAt: updatedAt.value,
      committedAt: committedAt.value,
      completedAt: completedAt.value,
      checksums: checksums.value,
      counts: counts.value,
      clientIdHash: clientIdHash.value,
      lastError: lastError.value,
    },
  };
}

export function serializeStorageMigrationRecord(record: StorageMigrationRecord): string {
  return JSON.stringify(record);
}

/**
 * Post-commit crashes (`committed` / `verified`) MUST resume forward to verification and cleanup;
 * callers must never blindly roll back to the pre-migration storage generation once committed.
 */
export function shouldResumeStorageMigrationForward(record: StorageMigrationRecord): boolean {
  return record.phase === "committed" || record.phase === "verified";
}

export function isStorageMigrationTerminalComplete(record: StorageMigrationRecord): boolean {
  return record.phase === "completed";
}
