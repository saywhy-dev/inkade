import { asWorkspaceId, computeSyncNamespaceId } from "@inkade/core";
import type {
  LocalOutboxStore,
  OutboxMutationRecord,
  SyncNamespaceInput,
  SyncNamespaceMeta,
} from "../types/index.ts";

export interface KeyValueStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SyncNamespaceRegistryOptions {
  readonly storage?: KeyValueStorageLike | undefined;
  readonly keyPrefix?: string | undefined;
}

export const DEFAULT_NAMESPACE_REGISTRY_PREFIX = "inkade:sync:" as const;

const LAST_ACTIVE_KEY_SUFFIX = "last_active_namespace";
const KNOWN_NAMESPACES_KEY_SUFFIX = "known_namespaces";

const NOOP_STORAGE: KeyValueStorageLike = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

function createSafeDefaultKeyValueStorage(): KeyValueStorageLike {
  try {
    if (typeof globalThis === "undefined") {
      return NOOP_STORAGE;
    }
    const candidate = (globalThis as { readonly localStorage?: unknown }).localStorage;
    if (
      candidate === null ||
      candidate === undefined ||
      typeof candidate !== "object" ||
      !("getItem" in candidate) ||
      typeof candidate.getItem !== "function" ||
      !("setItem" in candidate) ||
      typeof candidate.setItem !== "function" ||
      !("removeItem" in candidate) ||
      typeof candidate.removeItem !== "function"
    ) {
      return NOOP_STORAGE;
    }
    const backing = candidate as KeyValueStorageLike;
    return {
      getItem: (key) => {
        try {
          return backing.getItem(key);
        } catch {
          // Storage read can throw SecurityError in sandboxed or private browser contexts.
          return null;
        }
      },
      setItem: (key, value) => {
        try {
          backing.setItem(key, value);
        } catch {
          // Ignore storage write errors (e.g. quota or private mode) so cold boot stays resilient.
        }
      },
      removeItem: (key) => {
        try {
          backing.removeItem(key);
        } catch {
          // Ignore storage removal errors in restricted browser contexts.
        }
      },
    };
  } catch {
    // Accessing globalThis.localStorage itself throws SecurityError in restricted iframes/Workers.
    return NOOP_STORAGE;
  }
}

function isSyncNamespaceMeta(value: unknown): value is SyncNamespaceMeta {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const obj = value as Readonly<Record<string, unknown>>;
  return (
    typeof obj.namespace === "string" &&
    obj.namespace.length > 0 &&
    (obj.serverInstanceId === null || typeof obj.serverInstanceId === "string") &&
    typeof obj.serverOrigin === "string" &&
    typeof obj.workspaceId === "string" &&
    typeof obj.principalId === "string" &&
    typeof obj.updatedAt === "string"
  );
}

function normalizeParsedMeta(raw: SyncNamespaceMeta): SyncNamespaceMeta {
  return {
    namespace: raw.namespace,
    serverInstanceId: raw.serverInstanceId,
    serverOrigin: raw.serverOrigin,
    workspaceId: asWorkspaceId(raw.workspaceId),
    principalId: raw.principalId,
    updatedAt: raw.updatedAt,
  };
}

/**
 * Resolves the deterministic client storage namespace hash for `(serverInstanceId ?? serverOrigin, workspaceId, principalId)`.
 */
export function resolveSyncNamespace(input: SyncNamespaceInput): string {
  const identity =
    input.serverInstanceId !== undefined &&
    input.serverInstanceId !== null &&
    input.serverInstanceId.trim().length > 0
      ? input.serverInstanceId
      : input.serverOrigin;
  return computeSyncNamespaceId(identity, input.workspaceId, input.principalId);
}

/**
 * Lightweight namespace registry enabling 0ms offline cold boot from `lastActiveNamespace`
 * without waiting for `/api/v1/whoami`, plus seamless cross-origin Outbox migration when
 * `serverInstanceId` matches.
 */
export class SyncNamespaceRegistry {
  private readonly storage: KeyValueStorageLike;
  private readonly lastActiveKey: string;
  private readonly knownNamespacesKey: string;

  constructor(options?: SyncNamespaceRegistryOptions) {
    this.storage = options?.storage ?? createSafeDefaultKeyValueStorage();
    const prefix = options?.keyPrefix ?? DEFAULT_NAMESPACE_REGISTRY_PREFIX;
    this.lastActiveKey = `${prefix}${LAST_ACTIVE_KEY_SUFFIX}`;
    this.knownNamespacesKey = `${prefix}${KNOWN_NAMESPACES_KEY_SUFFIX}`;
  }

  getLastActiveNamespace(): SyncNamespaceMeta | null {
    const raw = this.storage.getItem(this.lastActiveKey);
    if (raw !== null) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isSyncNamespaceMeta(parsed)) {
          return normalizeParsedMeta(parsed);
        }
      } catch {
        // Ignore corrupted JSON in last_active_namespace and fall back to known list.
      }
    }
    const known = this.listKnownNamespaces();
    return known[0] ?? null;
  }

  setActiveNamespace(meta: SyncNamespaceMeta): void {
    const normalized = normalizeParsedMeta(meta);
    this.storage.setItem(this.lastActiveKey, JSON.stringify(normalized));

    const existing = this.listKnownNamespaces().filter(
      (item) => item.namespace !== normalized.namespace,
    );
    const updated = [normalized, ...existing];
    this.storage.setItem(this.knownNamespacesKey, JSON.stringify(updated));
  }

  listKnownNamespaces(): SyncNamespaceMeta[] {
    const raw = this.storage.getItem(this.knownNamespacesKey);
    if (raw === null) {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return [];
      }
      const valid: SyncNamespaceMeta[] = [];
      for (const item of parsed) {
        if (isSyncNamespaceMeta(item)) {
          valid.push(normalizeParsedMeta(item));
        }
      }
      return valid;
    } catch {
      // Return empty registry if stored JSON is corrupted.
      return [];
    }
  }

  findNamespacesByServerInstanceId(serverInstanceId: string): SyncNamespaceMeta[] {
    if (!serverInstanceId) {
      return [];
    }
    return this.listKnownNamespaces().filter(
      (item) => item.serverInstanceId === serverInstanceId,
    );
  }

  removeNamespace(namespace: string): void {
    const filtered = this.listKnownNamespaces().filter(
      (item) => item.namespace !== namespace,
    );
    if (filtered.length === 0) {
      this.storage.removeItem(this.knownNamespacesKey);
    } else {
      this.storage.setItem(this.knownNamespacesKey, JSON.stringify(filtered));
    }

    const activeRaw = this.storage.getItem(this.lastActiveKey);
    if (activeRaw !== null) {
      try {
        const parsed: unknown = JSON.parse(activeRaw);
        if (isSyncNamespaceMeta(parsed) && parsed.namespace === namespace) {
          this.storage.removeItem(this.lastActiveKey);
        }
      } catch {
        // Clear corrupted active entry on namespace removal.
        this.storage.removeItem(this.lastActiveKey);
      }
    }
  }
}

export interface OutboxMigrationResult {
  readonly movedMutations: number;
  readonly movedDeadLetters: number;
  readonly movedBlobs: number;
}

/**
 * Crash-safely moves all pending mutations, dead letters, blobs, aliases, merge reviews,
 * and diagnostics from `source` to `target` (e.g. after a server domain change preserving
 * `serverInstanceId`), clearing `source` only after `target` writes commit.
 */
export async function migrateOutboxBetweenNamespaces(
  source: LocalOutboxStore,
  target: LocalOutboxStore,
): Promise<OutboxMigrationResult> {
  if (source.namespace === target.namespace) {
    return { movedMutations: 0, movedDeadLetters: 0, movedBlobs: 0 };
  }

  const [mutations, deadLetters, blobs, aliases, mergeReviews, diagnostics] = await Promise.all([
    source.listMutations(),
    source.listDeadLetters(),
    source.listPendingBlobs(),
    source.listAliases(),
    source.listMergeReviews(),
    source.listDiagnostics(),
  ]);

  const existingTargetMutations = await target.listMutations();
  const existingTargetMutationIds = new Set(existingTargetMutations.map((m) => m.mutationId));
  const newClientSeqs: number[] = [];
  for (const mutation of mutations) {
    if (!existingTargetMutationIds.has(mutation.mutationId)) {
      newClientSeqs.push(await target.nextClientSeq());
    }
  }

  const existingDeadLetterIds = new Set(
    (await target.listDeadLetters()).map((item) => item.mutationId),
  );

  let movedMutations = 0;
  let movedDeadLetters = 0;

  await target.runAtomicOutboxTx(async (tx) => {
    const txExistingIds = new Set((await tx.getAllMutations()).map((m) => m.mutationId));
    let seqCursor = 0;

    for (const mutation of mutations) {
      if (txExistingIds.has(mutation.mutationId)) {
        continue;
      }
      const assignedSeq = newClientSeqs[seqCursor];
      seqCursor += 1;
      const migrated: OutboxMutationRecord =
        assignedSeq !== undefined
          ? { ...mutation, clientSeq: assignedSeq }
          : mutation;
      await tx.putMutation(migrated);
      movedMutations += 1;
    }

    for (const deadLetter of deadLetters) {
      if (existingDeadLetterIds.has(deadLetter.mutationId)) {
        continue;
      }
      await tx.putDeadLetter(deadLetter);
      movedDeadLetters += 1;
    }

    for (const alias of aliases) {
      await tx.putAlias(alias.entityType, alias.clientEntityId, alias.canonicalEntityId);
    }

    for (const review of mergeReviews) {
      await tx.putMergeReview(review);
    }
  });

  let movedBlobs = 0;
  for (const blob of blobs) {
    const existingBlob = await target.getPendingBlob(blob.attachmentId);
    if (existingBlob === null) {
      await target.putPendingBlob(blob);
      movedBlobs += 1;
    }
  }

  for (let i = diagnostics.length - 1; i >= 0; i -= 1) {
    const entry = diagnostics[i];
    if (entry !== undefined) {
      await target.appendDiagnostic(entry);
    }
  }

  await source.clearAll();

  return {
    movedMutations,
    movedDeadLetters,
    movedBlobs,
  };
}
