import type {
  BatchOutlineNodesRequestInput,
  CreateDocumentInput,
  DocumentId,
  DocumentRecord,
  UpdateDocumentInput,
  WorkspaceId,
} from "@inkade/core";
import type { InkadeClient } from "./client.ts";
import { InkadeApiError, isInkadeApiError } from "./errors.ts";

export type OfflineMutationStatus = "pending" | "retry_wait" | "dead_letter" | "evicted";

export interface OfflineMutationLastError {
  readonly status?: number | undefined;
  readonly code?: string | undefined;
  readonly message: string;
  readonly at: string;
  readonly serverDocument?: DocumentRecord | null | undefined;
}

export const DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS = 10;
export const DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS = 200;
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 5 * 60 * 1_000;

export type OfflineMutationPayload =
  | {
      readonly kind: "create_document";
      readonly workspaceId: WorkspaceId;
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

export type OfflineQueuedMutation = OfflineMutationPayload & {
  readonly id: string;
  readonly queuedAt: string;
  readonly sequence?: number | undefined;
  readonly attempts: number;
  readonly status?: OfflineMutationStatus | undefined;
  readonly nextRetryAt?: string | null | undefined;
  readonly lastError?: OfflineMutationLastError | null | undefined;
};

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

const enqueueClockByBackend = new WeakMap<
  OfflineMutationBackend,
  { lastMs: number; seq: number }
>();

function nextMonotonicEnqueueMeta(backend: OfflineMutationBackend): {
  readonly queuedAt: string;
  readonly sequence: number;
} {
  const state = enqueueClockByBackend.get(backend) ?? { lastMs: 0, seq: 0 };
  const nowMs = Date.now();
  const nextMs = nowMs > state.lastMs ? nowMs : state.lastMs + 1;
  const nextSeq = state.seq + 1;
  enqueueClockByBackend.set(backend, { lastMs: nextMs, seq: nextSeq });
  return {
    queuedAt: new Date(nextMs).toISOString(),
    sequence: nextSeq,
  };
}

const activeFlushByBackend = new WeakMap<OfflineMutationBackend, Promise<void>>();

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
    const code =
      "code" in error && typeof error.code === "string"
        ? error.code
        : undefined;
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
  const exponent = Math.max(0, Math.min(attempts - 1, 10));
  return Math.min(maxMs, baseMs * 2 ** exponent);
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

export async function enqueueOfflineMutationWithCache(
  backend: OfflineMutationBackend,
  payload: OfflineMutationPayload,
  mutationId: string,
): Promise<OfflineQueuedMutation> {
  const { queuedAt, sequence } = nextMonotonicEnqueueMeta(backend);
  const mutation: OfflineQueuedMutation = {
    ...payload,
    id: mutationId,
    queuedAt,
    sequence,
    attempts: 0,
    status: "pending",
    nextRetryAt: null,
    lastError: null,
  };
  await backend.putMutation(mutation);

  if (payload.kind === "update_document" && backend.getDocument && backend.putDocument) {
    const cached = await backend.getDocument(payload.documentId);
    if (cached) {
      await backend.putDocument({
        ...cached,
        ...(payload.input.title !== undefined ? { title: payload.input.title } : {}),
        ...(payload.input.contentMarkdown !== undefined
          ? { contentMarkdown: payload.input.contentMarkdown }
          : {}),
        ...(payload.input.tags !== undefined ? { tags: payload.input.tags } : {}),
        ...(payload.input.pinned !== undefined ? { pinned: payload.input.pinned } : {}),
        updatedAt: mutation.queuedAt,
      });
    }
  }

  return mutation;
}

/**
 * Caps the recoverable dead-letter bucket by marking the oldest overflow items `evicted`.
 * Evicted mutations stay on the backend (never deleted) so no user content is ever lost.
 */
async function enforceDeadLetterLimit(
  backend: OfflineMutationQueueBackend,
  maxDeadLetterItems: number,
): Promise<readonly OfflineQueuedMutation[]> {
  if (maxDeadLetterItems <= 0) return [];
  const all = await backend.listMutations();
  const deadLetters = all.filter((m) => m.status === "dead_letter");
  if (deadLetters.length <= maxDeadLetterItems) return [];

  const sortedOldestFirst = [...deadLetters].sort((a, b) =>
    (a.lastError?.at ?? a.queuedAt).localeCompare(b.lastError?.at ?? b.queuedAt),
  );
  const excess = sortedOldestFirst.length - maxDeadLetterItems;
  const evicted: OfflineQueuedMutation[] = [];
  for (let i = 0; i < excess; i++) {
    const oldest = sortedOldestFirst[i];
    if (!oldest) continue;
    const evictedMutation: OfflineQueuedMutation = { ...oldest, status: "evicted" };
    await backend.putMutation(evictedMutation);
    evicted.push(evictedMutation);
  }
  return evicted;
}

/**
 * Replays active queued offline mutations in FIFO order against `InkadeClient`.
 * Retryable errors (401/408/429/5xx/network) preserve the item in `retry_wait` with exponential
 * backoff and halt the FIFO loop immediately; non-retryable 4xx (400/403/404/409) or items
 * exceeding `maxRetryAttempts` move to `dead_letter` with full user content preserved.
 */
export function flushOfflineMutationQueue(
  backend: OfflineMutationBackend,
  client: InkadeClient,
  options?: FlushOfflineQueueOptions,
): Promise<FlushOfflineQueueResult> {
  const previous = activeFlushByBackend.get(backend) ?? Promise.resolve();
  const run = previous.then(() => flushOfflineMutationQueueInner(backend, client, options));
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  const tail = settled.finally(() => {
    if (activeFlushByBackend.get(backend) === tail) {
      activeFlushByBackend.delete(backend);
    }
  });
  activeFlushByBackend.set(backend, tail);
  return run;
}

async function flushOfflineMutationQueueInner(
  backend: OfflineMutationBackend,
  client: InkadeClient,
  options?: FlushOfflineQueueOptions,
): Promise<FlushOfflineQueueResult> {
  const queue = await backend.listMutations();
  const applied: string[] = [];
  const conflicts: OfflineMutationConflict[] = [];
  const failed: OfflineMutationFailure[] = [];
  const deadLetters: OfflineQueuedMutation[] = [];

  const nowMs = options?.now ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const maxRetryAttempts = options?.maxRetryAttempts ?? DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS;
  const requestedDeadLetterCap = options?.maxDeadLetterItems ?? DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS;
  // A non-positive cap must never disable the bound and let the bucket grow unboundedly.
  const maxDeadLetterItems =
    requestedDeadLetterCap > 0 ? requestedDeadLetterCap : DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS;
  const respectBackoff = options?.respectBackoff ?? true;

  const evictOverflowDeadLetters = async (): Promise<void> => {
    const evicted = await enforceDeadLetterLimit(backend, maxDeadLetterItems);
    for (const mutation of evicted) {
      options?.onDeadLetterEvicted?.(mutation);
    }
  };

  for (const mutation of queue) {
    if (mutation.status === "dead_letter" || mutation.status === "evicted") {
      continue;
    }

    if (respectBackoff && mutation.status === "retry_wait" && mutation.nextRetryAt) {
      const retryAtMs = Date.parse(mutation.nextRetryAt);
      if (Number.isFinite(retryAtMs) && retryAtMs > nowMs) {
        break;
      }
    }

    try {
      if (mutation.kind === "create_document") {
        const created = await client.documents.create(mutation.input);
        await backend.putDocument?.(created);
      } else if (mutation.kind === "update_document") {
        const updated = await client.documents.update(mutation.documentId, mutation.input);
        await backend.putDocument?.(updated);
      } else if (mutation.kind === "batch_outline") {
        await client.outlineNodes.batch({
          ...mutation.input,
          documentId: mutation.input.documentId ?? mutation.documentId,
        });
      } else if (mutation.kind === "daily_append") {
        const daily = await client.documents.getDaily(mutation.date);
        await client.outlineNodes.create({
          documentId: daily.document.id,
          parentNodeId: null,
          contentMarkdown: mutation.input.contentMarkdown,
          checked: mutation.input.checked ?? null,
          authorType: mutation.input.authorType ?? "human",
        });
        await backend.putDocument?.(daily.document);
      }
      await backend.deleteMutation(mutation.id);
      applied.push(mutation.id);
    } catch (error) {
      const classified = classifyOfflineMutationError(error);
      const nextAttempts = mutation.attempts + 1;

      if (error instanceof InkadeApiError && error.status === 409) {
        let serverDocument: DocumentRecord | null = null;
        if (mutation.kind === "update_document" || mutation.kind === "batch_outline") {
          serverDocument = await client.documents.get(mutation.documentId).catch(() => null);
          if (serverDocument) {
            await backend.putDocument?.(serverDocument);
          }
        }
        const deadMutation: OfflineQueuedMutation = {
          ...mutation,
          attempts: nextAttempts,
          status: "dead_letter",
          nextRetryAt: null,
          lastError: {
            status: 409,
            code: error.code,
            message: error.message,
            at: nowIso,
            serverDocument,
          },
        };
        await backend.putMutation(deadMutation);
        await evictOverflowDeadLetters();

        const conflict: OfflineMutationConflict = {
          mutation: deadMutation,
          status: 409,
          code: error.code,
          message: error.message,
          details: error.details,
          serverDocument,
        };
        conflicts.push(conflict);
        deadLetters.push(deadMutation);
        options?.onConflict?.(conflict);
        options?.onDeadLetter?.(deadMutation);
        continue;
      }

      const lastError: OfflineMutationLastError = {
        ...(classified.status !== undefined ? { status: classified.status } : {}),
        ...(classified.code !== undefined ? { code: classified.code } : {}),
        message: classified.message,
        at: nowIso,
      };

      if (classified.classification === "dead_letter" || nextAttempts >= maxRetryAttempts) {
        const deadMutation: OfflineQueuedMutation = {
          ...mutation,
          attempts: nextAttempts,
          status: "dead_letter",
          nextRetryAt: null,
          lastError,
        };
        await backend.putMutation(deadMutation);
        await evictOverflowDeadLetters();
        failed.push({ mutation: deadMutation, error, retryable: false });
        deadLetters.push(deadMutation);
        options?.onDeadLetter?.(deadMutation);
        continue;
      }

      const retryMutation: OfflineQueuedMutation = {
        ...mutation,
        attempts: nextAttempts,
        status: "retry_wait",
        nextRetryAt: computeOfflineNextRetryAt(nextAttempts, nowMs),
        lastError,
      };
      await backend.putMutation(retryMutation);
      failed.push({ mutation: retryMutation, error, retryable: true });
      break;
    }
  }

  const allAfter = await backend.listMutations();
  const deadLetterCount = allAfter.filter((m) => m.status === "dead_letter").length;
  const remaining = allAfter.filter(
    (m) => m.status !== "dead_letter" && m.status !== "evicted",
  ).length;
  return { applied, conflicts, failed, deadLetters, remaining, deadLetterCount };
}

export async function listDeadLetterMutations(
  backend: OfflineMutationQueueBackend,
  options?: { readonly includeEvicted?: boolean | undefined },
): Promise<readonly OfflineQueuedMutation[]> {
  const all = await backend.listMutations();
  return all.filter(
    (m) =>
      m.status === "dead_letter" || (options?.includeEvicted === true && m.status === "evicted"),
  );
}

export async function listEvictedMutations(
  backend: OfflineMutationQueueBackend,
): Promise<readonly OfflineQueuedMutation[]> {
  const all = await backend.listMutations();
  return all.filter((m) => m.status === "evicted");
}

export async function listActiveMutations(
  backend: OfflineMutationQueueBackend,
): Promise<readonly OfflineQueuedMutation[]> {
  const all = await backend.listMutations();
  return all.filter((m) => m.status !== "dead_letter" && m.status !== "evicted");
}

export async function retryDeadLetterMutation(
  backend: OfflineMutationQueueBackend,
  mutationId: string,
): Promise<OfflineQueuedMutation | null> {
  const all = await backend.listMutations();
  const existing = all.find((m) => m.id === mutationId);
  if (!existing) return null;

  const reset: OfflineQueuedMutation = {
    ...existing,
    status: "pending",
    attempts: 0,
    nextRetryAt: null,
    lastError: null,
  };
  await backend.putMutation(reset);
  return reset;
}

export async function discardDeadLetterMutation(
  backend: OfflineMutationQueueBackend,
  mutationId: string,
): Promise<boolean> {
  const all = await backend.listMutations();
  const existing = all.find((m) => m.id === mutationId);
  if (!existing) return false;
  await backend.deleteMutation(mutationId);
  return true;
}

export function formatDeadLetterAsMarkdown(mutation: OfflineQueuedMutation): string {
  const lines: string[] = [];
  const errParts: string[] = [];
  if (mutation.lastError?.status !== undefined) errParts.push(`HTTP ${mutation.lastError.status}`);
  if (mutation.lastError?.code) errParts.push(mutation.lastError.code);
  if (mutation.lastError?.message) errParts.push(mutation.lastError.message);
  const errorLine = errParts.length > 0 ? errParts.join(" · ") : "none";

  if (mutation.kind === "create_document") {
    lines.push(`# ${mutation.input.title}`);
    lines.push("");
    lines.push(`- Kind: ${mutation.input.kind}`);
    lines.push(`- Space: ${mutation.input.spaceId}`);
    if (mutation.input.tags && mutation.input.tags.length > 0) {
      lines.push(`- Tags: ${mutation.input.tags.map((t) => `#${t}`).join(" ")}`);
    }
    if (mutation.input.sourceUrl) {
      lines.push(`- Source: ${mutation.input.sourceUrl}`);
    }
    lines.push(`- Queued: ${mutation.queuedAt}`);
    lines.push(`- Error: ${errorLine}`);
    lines.push("");
    if (mutation.input.contentMarkdown) {
      lines.push(mutation.input.contentMarkdown);
    }
  } else if (mutation.kind === "update_document") {
    lines.push(`# ${mutation.input.title ?? `Update ${mutation.documentId}`}`);
    lines.push("");
    lines.push(`- Document ID: ${mutation.documentId}`);
    if (mutation.input.tags && mutation.input.tags.length > 0) {
      lines.push(`- Tags: ${mutation.input.tags.map((t) => `#${t}`).join(" ")}`);
    }
    lines.push(`- Queued: ${mutation.queuedAt}`);
    lines.push(`- Error: ${errorLine}`);
    if (mutation.lastError?.serverDocument) {
      lines.push(
        `- Server Version: ${mutation.lastError.serverDocument.version} (${mutation.lastError.serverDocument.title})`,
      );
    }
    lines.push("");
    if (mutation.input.contentMarkdown !== undefined) {
      lines.push(mutation.input.contentMarkdown);
    }
  } else if (mutation.kind === "daily_append") {
    lines.push(`# Daily ${mutation.date}`);
    lines.push("");
    lines.push(`- Queued: ${mutation.queuedAt}`);
    lines.push(`- Error: ${errorLine}`);
    lines.push("");
    lines.push(mutation.input.contentMarkdown);
  } else if (mutation.kind === "batch_outline") {
    lines.push(`# Outline Batch (${mutation.documentId})`);
    lines.push("");
    lines.push(`- Document ID: ${mutation.documentId}`);
    lines.push(`- Queued: ${mutation.queuedAt}`);
    lines.push(`- Error: ${errorLine}`);
    lines.push("");
    for (const op of mutation.input.operations) {
      const content =
        "contentMarkdown" in op && typeof op.contentMarkdown === "string"
          ? op.contentMarkdown
          : JSON.stringify(op);
      lines.push(`- [${op.op}] ${content}`);
    }
  }

  return lines.join("\n").trimEnd();
}
