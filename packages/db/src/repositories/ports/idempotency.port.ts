import type {
  WorkspaceId,
} from "@inkade/core";

export const IDEMPOTENCY_KEY_STATUSES = ["pending", "completed"] as const;
export type IdempotencyKeyStatus = (typeof IDEMPOTENCY_KEY_STATUSES)[number];

export interface IdempotencyKeyRecord {
  readonly id: string;
  /** Deterministic hash of the canonical request payload claimed by this key. */
  readonly requestHash: string | null;
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
  readonly scope: string;
  readonly key: string;
  readonly resourceId: string | null;
  readonly responseJson: string | null;
  readonly status: IdempotencyKeyStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface IdempotencyScope {
  readonly workspaceId: WorkspaceId;
  readonly principalId: string;
  readonly scope: string;
  readonly key: string;
}

export interface ClaimIdempotencyKeyInput extends IdempotencyScope {
  readonly requestHash: string;
  readonly id: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface ClaimIdempotencyKeyResult {
  /** True when this caller inserted the claim row and therefore owns the create. */
  readonly claimed: boolean;
  /** Current row after the claim attempt (the caller's pending row or a pre-existing one). */
  readonly record: IdempotencyKeyRecord;
}

export interface CompleteIdempotencyKeyInput extends IdempotencyScope {
  readonly requestHash: string;
  readonly resourceId: string;
  readonly responseJson: string;
}

/**
 * Narrow persistence port for the client-supplied idempotency ledger used by create-style write
 * entry points (`POST /documents`, `POST /tasks`). Implementations must make `claim` atomic so two
 * concurrent retries of the same key can never both win the create.
 */
export interface IdempotencyRepo {
  find(scope: IdempotencyScope): Promise<IdempotencyKeyRecord | null>;
  claim(input: ClaimIdempotencyKeyInput): Promise<ClaimIdempotencyKeyResult>;
  complete(input: CompleteIdempotencyKeyInput): Promise<void>;
  release(scope: IdempotencyScope): Promise<void>;
  purgeExpired(nowIso: string): Promise<number>;
}
