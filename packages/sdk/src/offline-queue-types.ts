import type {
  BatchOutlineNodesRequestInput,
  CreateDocumentInput,
  DocumentId,
  DocumentRecord,
  UpdateDocumentInput,
  WorkspaceId,
} from "@inkade/core";
import type { InkadeClient } from "./client.ts";
import { isInkadeApiError, isLikelyNetworkError } from "./errors.ts";
import { computeExponentialBackoffMs } from "./http-transport.ts";

export { isLikelyNetworkError };

export type OfflineMutationStatus = "pending" | "retry_wait" | "dead_letter" | "evicted";

export interface OfflineMutationLastError {
  readonly status?: number | undefined;
  readonly code?: string | undefined;
  readonly message: string;
  readonly at: string;
  readonly serverDocument?: DocumentRecord | null | undefined;
}

export type OfflineMutationError = OfflineMutationLastError;

export const DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS = 10;
export const DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS = 200;
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 5 * 60 * 1_000;

export type OfflineMutationPayload =
  | {
      readonly kind: "create_document";
      readonly workspaceId: WorkspaceId;
      /** Stable server-side dedupe key preserved across queue rehydration and replays. */
      readonly idempotencyKey?: string | undefined;
      readonly clientTempId?: string | undefined;
      readonly input: CreateDocumentInput;
    }
  | {
      readonly kind: "update_document";
      readonly workspaceId: WorkspaceId;
      readonly documentId: DocumentId;
      readonly input: UpdateDocumentInput;
    }
  | {
      readonly kind: "batch_outline";
      readonly workspaceId: WorkspaceId;
      readonly documentId: DocumentId;
      readonly input: BatchOutlineNodesRequestInput;
    }
  | {
      readonly kind: "daily_append";
      readonly workspaceId: WorkspaceId;
      readonly date: string;
      readonly input: {
        readonly contentMarkdown: string;
        readonly checked?: boolean | null | undefined;
        readonly authorType?: "human" | "agent" | undefined;
      };
    };

export interface OfflineMutationEnvelopeMeta {
  readonly id: string;
  readonly queuedAt: string;
  readonly sequence?: number | undefined;
  readonly attempts: number;
}

export type PendingOfflineMutation = OfflineMutationPayload &
  OfflineMutationEnvelopeMeta & {
    readonly status?: "pending" | undefined;
    readonly nextRetryAt?: null | undefined;
    readonly lastError?: undefined;
  };

export type RetryWaitOfflineMutation = OfflineMutationPayload &
  OfflineMutationEnvelopeMeta & {
    readonly status: "retry_wait";
    readonly nextRetryAt: string;
    readonly lastError: OfflineMutationLastError;
  };

export type DeadLetterOfflineMutation = OfflineMutationPayload &
  OfflineMutationEnvelopeMeta & {
    readonly status: "dead_letter";
    readonly nextRetryAt: null;
    readonly lastError: OfflineMutationLastError;
  };

export type EvictedOfflineMutation = OfflineMutationPayload &
  OfflineMutationEnvelopeMeta & {
    readonly status: "evicted";
    readonly nextRetryAt?: null | undefined;
    readonly lastError?: OfflineMutationLastError | undefined;
  };

export type OfflineQueuedMutation =
  | PendingOfflineMutation
  | RetryWaitOfflineMutation
  | DeadLetterOfflineMutation
  | EvictedOfflineMutation;

export function isPendingOfflineMutation(
  mutation: OfflineQueuedMutation,
): mutation is PendingOfflineMutation {
  return mutation.status === undefined || mutation.status === "pending";
}

export function isRetryWaitOfflineMutation(
  mutation: OfflineQueuedMutation,
): mutation is RetryWaitOfflineMutation {
  return mutation.status === "retry_wait";
}

export function isDeadLetterOfflineMutation(
  mutation: OfflineQueuedMutation,
): mutation is DeadLetterOfflineMutation {
  return mutation.status === "dead_letter";
}

export function isEvictedOfflineMutation(
  mutation: OfflineQueuedMutation,
): mutation is EvictedOfflineMutation {
  return mutation.status === "evicted";
}

export type OfflineMutationGateway = Pick<InkadeClient, "documents" | "outlineNodes">;

export function compareOfflineQueuedMutations(
  a: OfflineQueuedMutation,
  b: OfflineQueuedMutation,
): number {
  const byTime = a.queuedAt.localeCompare(b.queuedAt);
  if (byTime !== 0) return byTime;
  if (a.sequence !== undefined && b.sequence !== undefined && a.sequence !== b.sequence) {
    return a.sequence - b.sequence;
  }
  return a.id.localeCompare(b.id);
}

export interface OfflineMutationConflict {
  readonly mutation: OfflineQueuedMutation;
  readonly status: 409;
  readonly code: string;
  readonly message: string;
  readonly details?: Record<string, unknown> | undefined;
  readonly serverDocument?: DocumentRecord | null | undefined;
}

export interface OfflineMutationFailure {
  readonly mutation: OfflineQueuedMutation;
  readonly error: unknown;
  readonly retryable: boolean;
}

export interface FlushOfflineQueueResult {
  readonly applied: readonly string[];
  readonly conflicts: readonly OfflineMutationConflict[];
  readonly failed: readonly OfflineMutationFailure[];
  readonly deadLetters: readonly OfflineQueuedMutation[];
  readonly remaining: number;
  readonly deadLetterCount: number;
}

export interface FlushOfflineQueueOptions {
  readonly onConflict?: ((conflict: OfflineMutationConflict) => void) | undefined;
  readonly onDeadLetter?: ((mutation: OfflineQueuedMutation) => void) | undefined;
  /** Fired when a dead letter beyond `maxDeadLetterItems` is retained as `evicted` (never deleted). */
  readonly onDeadLetterEvicted?: ((mutation: OfflineQueuedMutation) => void) | undefined;
  /** Fired when an unauthorized (401) response pauses the FIFO queue without burning retry attempts. */
  readonly onAuthRequired?:
    | ((context: {
        readonly mutation: OfflineQueuedMutation;
        readonly error: unknown;
      }) => void | Promise<void>)
    | undefined;
  /** Whether HTTP 401 enters exponential backoff instead of pausing the queue (default `false`). */
  readonly retryOnUnauthorized?: boolean | undefined;
  readonly respectBackoff?: boolean | undefined;
  readonly now?: number | undefined;
  readonly maxRetryAttempts?: number | undefined;
  readonly maxDeadLetterItems?: number | undefined;
}

export type OfflineErrorClassification = "retryable" | "dead_letter";

export interface ClassifiedOfflineError {
  readonly classification: OfflineErrorClassification;
  readonly status?: number | undefined;
  readonly code?: string | undefined;
  readonly message: string;
}

export function isRetryableOfflineStatus(status: number): boolean {
  return status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;
}

function extractOfflineErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "number" || typeof error === "boolean" || typeof error === "bigint") {
    return String(error);
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const msg = error.message;
    if (typeof msg === "string" && msg.trim().length > 0) return msg;
  }
  try {
    return JSON.stringify(error) ?? "Unknown offline error";
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return "Unknown offline error";
  }
}

export function classifyOfflineMutationError(error: unknown): ClassifiedOfflineError {
  if (isInkadeApiError(error)) {
    return {
      classification: isRetryableOfflineStatus(error.status) ? "retryable" : "dead_letter",
      status: error.status,
      code: error.code,
      message: error.message,
    };
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
  ) {
    const status = error.status;
    const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
    return {
      classification: isRetryableOfflineStatus(status) ? "retryable" : "dead_letter",
      status,
      ...(code ? { code } : {}),
      message: extractOfflineErrorMessage(error),
    };
  }
  return {
    classification: "retryable",
    message: extractOfflineErrorMessage(error),
  };
}

export function computeOfflineRetryBackoffMs(
  attempts: number,
  baseMs = INITIAL_BACKOFF_MS,
  maxMs = MAX_BACKOFF_MS,
): number {
  return computeExponentialBackoffMs(attempts, {
    initialDelayMs: baseMs,
    maxDelayMs: maxMs,
    maxExponent: 10,
  });
}

export function computeOfflineNextRetryAt(attempts: number, nowMs = Date.now()): string {
  return new Date(nowMs + computeOfflineRetryBackoffMs(attempts)).toISOString();
}

export interface OfflineMutationQueueBackend {
  listMutations(): Promise<readonly OfflineQueuedMutation[]>;
  putMutation(mutation: OfflineQueuedMutation): Promise<void>;
  deleteMutation(mutationId: string): Promise<void>;
  clearMutations(): Promise<void>;
}

export interface OfflineCacheBackend extends OfflineMutationQueueBackend {
  getDocument(documentId: DocumentId): Promise<DocumentRecord | null>;
  putDocument(document: DocumentRecord): Promise<void>;
  listDocuments(): Promise<readonly DocumentRecord[]>;
  deleteDocument(documentId: DocumentId): Promise<void>;
}

export type OfflineMutationBackend = OfflineMutationQueueBackend &
  Partial<Pick<OfflineCacheBackend, "getDocument" | "putDocument">>;

export class MemoryOfflineCacheBackend implements OfflineCacheBackend {
  private readonly docs = new Map<DocumentId, DocumentRecord>();
  private readonly mutations = new Map<string, OfflineQueuedMutation>();

  getDocument(documentId: DocumentId): Promise<DocumentRecord | null> {
    return Promise.resolve(this.docs.get(documentId) ?? null);
  }

  putDocument(document: DocumentRecord): Promise<void> {
    this.docs.set(document.id, document);
    return Promise.resolve();
  }

  listDocuments(): Promise<readonly DocumentRecord[]> {
    return Promise.resolve([...this.docs.values()]);
  }

  deleteDocument(documentId: DocumentId): Promise<void> {
    this.docs.delete(documentId);
    return Promise.resolve();
  }

  listMutations(): Promise<readonly OfflineQueuedMutation[]> {
    return Promise.resolve([...this.mutations.values()].sort(compareOfflineQueuedMutations));
  }

  putMutation(mutation: OfflineQueuedMutation): Promise<void> {
    this.mutations.set(mutation.id, mutation);
    return Promise.resolve();
  }

  deleteMutation(mutationId: string): Promise<void> {
    this.mutations.delete(mutationId);
    return Promise.resolve();
  }

  clearMutations(): Promise<void> {
    this.mutations.clear();
    return Promise.resolve();
  }
}
