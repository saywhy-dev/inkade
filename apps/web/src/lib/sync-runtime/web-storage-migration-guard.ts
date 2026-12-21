import { ignoreExpectedError } from "@inkade/core";
import {
  isStorageMigrationTerminalComplete,
  parseStorageMigrationRecord,
  serializeStorageMigrationRecord,
  shouldResumeStorageMigrationForward,
  type LocalCodecParseFailureReason,
  type StorageMigrationRecord,
} from "@inkade/core/worker-safe";
import type { KeyValueStorageLike } from "@inkade/sync-engine/browser";

const WEB_STORAGE_MIGRATION_RECORD_KEY = "inkade:sync:migration_v3_v4:v1" as const;
export const SYNC_CLIENT_ID_KEY_PREFIX = "inkade:sync:client-id:v1:" as const;

export function getWebStorageMigrationRecordKey(targetNamespace: string): string {
  return `${WEB_STORAGE_MIGRATION_RECORD_KEY}:${targetNamespace}`;
}

const PROTECTED_DRAFT_AND_QUEUE_PREFIXES = [
  "inkade:new-doc-draft:v1:",
  "inkade:new-doc-draft-active:v1:",
  "inkade:new-doc-draft-create-started:v1:",
  "inkade:doc-emergency-draft:v1:",
  "inkade:doc-emergency-conflict:v1:",
  "inkade:outline-emergency-ops:v1:",
  "inkade:offline-create-queue:v1:",
  "inkade:qc-offline-queue",
  "inkade:quick-capture-draft:v1",
  "inkade:inbox:binding-",
] as const;

const PROTECTED_SINGLE_KEY_PREFIXES = [
  "inkade:sync:generation_fence:v1",
  "inkade:sync:migration_v3_v4:v1",
  "inkade:isolated-owner-drafts:v1:",
  "inkade:isolated-owner-escape-bundle:v1:",
  "inkade:protocol-mismatch-blocked:v1:",
  "inkade:session-exit-audit:v1",
] as const;

export type WebStorageMigrationErrorCode =
  | "corrupt_fence"
  | "corrupt_migration_record"
  | "quota_exceeded"
  | "reconciliation_failed"
  | "verification_failed"
  | "old_handle_busy"
  | "stale_writer_blocked"
  | "migration_aborted";

export class WebStorageMigrationError extends Error {
  readonly code: WebStorageMigrationErrorCode;
  readonly fromNamespace?: string | undefined;
  readonly toNamespace?: string | undefined;

  constructor(
    code: WebStorageMigrationErrorCode,
    message: string,
    options?: {
      readonly cause?: unknown;
      readonly fromNamespace?: string | undefined;
      readonly toNamespace?: string | undefined;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "WebStorageMigrationError";
    this.code = code;
    this.fromNamespace = options?.fromNamespace;
    this.toNamespace = options?.toNamespace;
  }
}

export type StorageMigrationRecordInspection =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly record: StorageMigrationRecord }
  | {
      readonly status: "corrupt";
      readonly key: string;
      readonly reason: LocalCodecParseFailureReason | "storage_read_error";
      readonly detail: string;
      readonly raw: string | null;
    };

export function resolveMigrationKeyValueStorage(
  override?: KeyValueStorageLike,
): KeyValueStorageLike | null {
  if (override) return override;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch (err) {
    ignoreExpectedError(err, "storage_unavailable");
    return null;
  }
}

export function getSyncClientIdStorageKey(namespace: string): string {
  return `${SYNC_CLIENT_ID_KEY_PREFIX}${namespace}`;
}

export function isProtectedStorageKey(key: string): boolean {
  return (
    PROTECTED_SINGLE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)) ||
    PROTECTED_DRAFT_AND_QUEUE_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}

export function listStorageKeys(storage: KeyValueStorageLike | null): string[] {
  if (!storage) return [];
  const maybeEnumerable = storage as {
    readonly length?: unknown;
    readonly key?: ((index: number) => string | null) | undefined;
  };
  if (typeof maybeEnumerable.length !== "number" || typeof maybeEnumerable.key !== "function") {
    return [];
  }
  const keys: string[] = [];
  for (let i = 0; i < maybeEnumerable.length; i += 1) {
    const key = maybeEnumerable.key(i);
    if (key !== null) keys.push(key);
  }
  return keys;
}

export function countProtectedDraftEntries(storage: KeyValueStorageLike | null): number {
  let count = 0;
  for (const key of listStorageKeys(storage)) {
    if (PROTECTED_DRAFT_AND_QUEUE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      if (storage?.getItem(key) !== null) {
        count += 1;
      }
    }
  }
  return count;
}

export interface WebMigrationRecordScope {
  readonly targetNamespace?: string | undefined;
  readonly candidateNamespaces?: readonly string[] | undefined;
}

function readAndParseMigrationKey(
  storage: KeyValueStorageLike,
  key: string,
): StorageMigrationRecordInspection {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch (err) {
    return {
      status: "corrupt",
      key,
      reason: "storage_read_error",
      detail: err instanceof Error ? err.message : String(err),
      raw: null,
    };
  }
  const parsed = parseStorageMigrationRecord(raw);
  if (parsed === null) {
    return { status: "missing" };
  }
  if (!parsed.ok) {
    return {
      status: "corrupt",
      key,
      reason: parsed.reason,
      detail: parsed.detail,
      raw,
    };
  }
  return { status: "ok", record: parsed.value };
}

function listAllMigrationRecordKeys(storage: KeyValueStorageLike): string[] {
  const keys = new Set<string>();
  keys.add(WEB_STORAGE_MIGRATION_RECORD_KEY);
  const scopedPrefix = `${WEB_STORAGE_MIGRATION_RECORD_KEY}:`;
  for (const key of listStorageKeys(storage)) {
    if (key === WEB_STORAGE_MIGRATION_RECORD_KEY || key.startsWith(scopedPrefix)) {
      keys.add(key);
    }
  }
  return [...keys];
}

function recordMatchesScope(
  record: StorageMigrationRecord,
  scope: WebMigrationRecordScope,
): boolean {
  if (scope.targetNamespace && record.toNamespace === scope.targetNamespace) {
    return true;
  }
  if (
    scope.candidateNamespaces &&
    (scope.candidateNamespaces.includes(record.fromNamespace) ||
      scope.candidateNamespaces.includes(record.toNamespace))
  ) {
    return true;
  }
  return false;
}

export function inspectWebStorageMigrationRecord(
  override?: KeyValueStorageLike,
  scope?: WebMigrationRecordScope,
): StorageMigrationRecordInspection {
  const storage = resolveMigrationKeyValueStorage(override);
  if (!storage) return { status: "missing" };

  if (scope?.targetNamespace) {
    const scopedKey = getWebStorageMigrationRecordKey(scope.targetNamespace);
    const scoped = readAndParseMigrationKey(storage, scopedKey);
    if (scoped.status !== "missing") return scoped;
  }

  if (scope?.targetNamespace || (scope?.candidateNamespaces && scope.candidateNamespaces.length > 0)) {
    const allKeys = listAllMigrationRecordKeys(storage);
    for (const key of allKeys) {
      if (scope.targetNamespace && key === getWebStorageMigrationRecordKey(scope.targetNamespace)) {
        continue;
      }
      const found = readAndParseMigrationKey(storage, key);
      if (found.status === "corrupt") return found;
      if (found.status === "ok" && recordMatchesScope(found.record, scope)) {
        return found;
      }
    }
    return { status: "missing" };
  }

  const allKeys = listAllMigrationRecordKeys(storage);
  for (const key of allKeys) {
    const found = readAndParseMigrationKey(storage, key);
    if (found.status !== "missing") return found;
  }
  return { status: "missing" };
}

export function hasAnyWebStorageMigrationRecord(override?: KeyValueStorageLike): boolean {
  const storage = resolveMigrationKeyValueStorage(override);
  if (!storage) return false;
  for (const key of listAllMigrationRecordKeys(storage)) {
    if (readAndParseMigrationKey(storage, key).status !== "missing") {
      return true;
    }
  }
  return false;
}

/**
 * Writes the migration record via direct `storage.setItem` (never swallowing quota errors)
 * scoped by target namespace (`inkade:sync:migration_v3_v4:v1:<toNamespace>`) and confirms
 * the serialized payload round-trips cleanly through the frozen codec.
 */
export function writeWebStorageMigrationRecordStrict(
  record: StorageMigrationRecord,
  override?: KeyValueStorageLike,
): void {
  const storage = resolveMigrationKeyValueStorage(override);
  if (!storage) {
    throw new WebStorageMigrationError(
      "migration_aborted",
      "Shared storage unavailable while persisting storage migration record",
      { fromNamespace: record.fromNamespace, toNamespace: record.toNamespace },
    );
  }
  const serialized = serializeStorageMigrationRecord(record);
  const preCheck = parseStorageMigrationRecord(serialized);
  if (preCheck === null || !preCheck.ok) {
    throw new WebStorageMigrationError(
      "corrupt_migration_record",
      `Refusing to persist invalid storage migration record: ${preCheck === null ? "empty" : preCheck.detail}`,
      { fromNamespace: record.fromNamespace, toNamespace: record.toNamespace },
    );
  }
  const scopedKey = getWebStorageMigrationRecordKey(record.toNamespace);
  storage.setItem(scopedKey, serialized);
  const confirmed = inspectWebStorageMigrationRecord(storage, {
    targetNamespace: record.toNamespace,
  });
  if (
    confirmed.status !== "ok" ||
    confirmed.record.phase !== record.phase ||
    confirmed.record.fromNamespace !== record.fromNamespace ||
    confirmed.record.toNamespace !== record.toNamespace
  ) {
    throw new WebStorageMigrationError(
      "migration_aborted",
      "Failed read-back verification of persisted storage migration record",
      { fromNamespace: record.fromNamespace, toNamespace: record.toNamespace },
    );
  }
}

/**
 * Fail-closed stale-writer barrier. Rejects writes targeting a source namespace once a storage
 * migration record has entered `committed`, `verified`, or `completed`, or if any record itself
 * is corrupt.
 */
export function assertNamespaceNotSupersededByStorageMigration(
  namespace: string,
  override?: KeyValueStorageLike,
): void {
  const storage = resolveMigrationKeyValueStorage(override);
  if (!storage) return;
  for (const key of listAllMigrationRecordKeys(storage)) {
    const inspection = readAndParseMigrationKey(storage, key);
    if (inspection.status === "missing") continue;
    if (inspection.status === "corrupt") {
      throw new WebStorageMigrationError(
        "corrupt_migration_record",
        `Shared writes blocked: persisted storage migration record is corrupt (${inspection.reason}): ${inspection.detail}`,
        { fromNamespace: namespace },
      );
    }
    const { record } = inspection;
    if (
      record.fromNamespace === namespace &&
      (shouldResumeStorageMigrationForward(record) || isStorageMigrationTerminalComplete(record))
    ) {
      throw new WebStorageMigrationError(
        "stale_writer_blocked",
        `Stale writer blocked: namespace "${namespace}" has migrated to "${record.toNamespace}" (phase=${record.phase})`,
        { fromNamespace: record.fromNamespace, toNamespace: record.toNamespace },
      );
    }
  }
}

export function resolveMigratedTargetNamespaceIfActive(
  candidateNamespaces: readonly string[],
  override?: KeyValueStorageLike,
): string | null {
  const inspection = inspectWebStorageMigrationRecord(override, { candidateNamespaces });
  if (inspection.status !== "ok") return null;
  const { record } = inspection;
  if (
    !shouldResumeStorageMigrationForward(record) &&
    !isStorageMigrationTerminalComplete(record)
  ) {
    return null;
  }
  if (
    candidateNamespaces.includes(record.fromNamespace) ||
    candidateNamespaces.includes(record.toNamespace)
  ) {
    return record.toNamespace;
  }
  return null;
}
