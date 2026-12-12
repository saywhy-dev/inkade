import { readStorageJson, writeStorageJson } from "../storage.ts";

/** Durable, content-free audit trail for every local session-data purge decision. */
export type SessionExitAuditKind =
  | "user_sign_out"
  | "user_confirmed_discard"
  | "forced_revocation"
  | "identity_switch_purged"
  | "identity_switch_deferred"
  | "exit_blocked"
  | "backup_exported";

/**
 * Closed set of machine reasons. Free-form strings are rejected on purpose so no document text,
 * token, email or file name can ever leak into the audit trail.
 */
export type SessionExitAuditReason =
  | "token_revoked"
  | "session_revoked"
  | "permission_revoked"
  | "user_confirmed"
  | "identity_switch";

export interface SessionExitAuditCounts {
  readonly pending: number;
  readonly conflicts: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly mergeReviews: number;
  readonly localDrafts: number;
}

export interface SessionExitAuditEntry {
  readonly at: string;
  readonly kind: SessionExitAuditKind;
  readonly reason: SessionExitAuditReason | null;
  readonly counts: SessionExitAuditCounts;
}

const SESSION_EXIT_AUDIT_STORAGE_KEY = "inkade:session-exit-audit:v1";
const MAX_AUDIT_ENTRIES = 20;

const ZERO_COUNTS: SessionExitAuditCounts = {
  pending: 0,
  conflicts: 0,
  deadLetters: 0,
  attachments: 0,
  mergeReviews: 0,
  localDrafts: 0,
};

function isAuditEntry(value: unknown): value is SessionExitAuditEntry {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record["at"] === "string" && typeof record["kind"] === "string";
}

/** Reads the bounded audit trail (newest first). Never contains document text or credentials. */
export function listSessionExitAudit(): readonly SessionExitAuditEntry[] {
  const parsed = readStorageJson<unknown>(defaultStorage(), SESSION_EXIT_AUDIT_STORAGE_KEY);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isAuditEntry);
}

function defaultStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

/**
 * Appends one purge decision to the audit trail. Only counts and closed-set reasons are stored, so
 * the record survives the wipe it describes without preserving any user content or secret.
 */
export function recordSessionExitAudit(entry: {
  readonly kind: SessionExitAuditKind;
  readonly reason?: SessionExitAuditReason | null | undefined;
  readonly counts?: Partial<SessionExitAuditCounts> | undefined;
}): void {
  const storage = defaultStorage();
  if (!storage) return;
  const record: SessionExitAuditEntry = {
    at: new Date().toISOString(),
    kind: entry.kind,
    reason: entry.reason ?? null,
    counts: { ...ZERO_COUNTS, ...entry.counts },
  };
  const next = [record, ...listSessionExitAudit()].slice(0, MAX_AUDIT_ENTRIES);
  writeStorageJson(storage, SESSION_EXIT_AUDIT_STORAGE_KEY, next);
}
