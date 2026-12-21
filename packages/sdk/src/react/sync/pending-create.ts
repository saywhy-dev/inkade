import type { DocumentId, SyncMutationOp } from "@inkade/core";
import { useEffect, useSyncExternalStore } from "react";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import { useEngineStateSubscription } from "./sync-engine-store.ts";
import { CORE_ENTITY_TYPES, SYNC_OP_NAMES } from "@inkade/core/pure";

/**
 * In-process registry of entities that were optimistically created locally and whose
 * `object.upsert(document)` mutation has not been acknowledged by the remote yet.
 *
 * The marker is written synchronously before navigation, so the document page can suppress
 * remote-dependent queries on its very first render instead of racing a 404 burst.
 */
const pendingCreateIds = new Set<string>();
const listeners = new Set<() => void>();

function notifyPendingCreateListeners(): void {
  for (const listener of listeners) listener();
}

/** Marks a document as locally created but not yet remotely confirmed. Idempotent. */
export function markPendingCreate(documentId: DocumentId): void {
  if (pendingCreateIds.has(documentId)) return;
  pendingCreateIds.add(documentId);
  notifyPendingCreateListeners();
}

/** Clears the pending marker after the remote acknowledged the create (or the create failed). */
export function clearPendingCreate(documentId: DocumentId): void {
  if (!pendingCreateIds.delete(documentId)) return;
  notifyPendingCreateListeners();
}

/** Synchronous snapshot used by both React and non-React callers. */
export function isPendingCreate(documentId: DocumentId): boolean {
  return pendingCreateIds.has(documentId);
}

/** Subscribes to pending-create transitions for `useSyncExternalStore`. */
export function subscribePendingCreate(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test-only reset so suites do not leak markers across cases. */
export function resetPendingCreateForTests(): void {
  pendingCreateIds.clear();
  notifyPendingCreateListeners();
}

function hasUnconfirmedCreateMutation(
  mutations: readonly { readonly op: SyncMutationOp }[],
  documentId: DocumentId,
): boolean {
  return mutations.some(
    (mutation) =>
      mutation.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert &&
      mutation.op.entityType === CORE_ENTITY_TYPES.byKey.Document &&
      mutation.op.entityId === documentId,
  );
}

/**
 * True while `documentId` is a locally optimistic create that no remote confirmation has settled.
 * React consumers pass this to `enabled` so remote-only secondary queries stay at zero requests.
 *
 * The synchronous registry gate closes the first-render race; the effect below keeps the marker
 * honest against the durable outbox (`object.upsert(document)` still queued) and the replica row
 * (`syncSeq === 0` means the server never confirmed the entity yet). It also adopts a pending
 * create discovered after a reload, where only the outbox survives.
 */
export function usePendingCreateEntity(documentId?: DocumentId): boolean {
  const ctx = useOptionalSyncEngine();
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const replicaStore = ctx?.replicaStore ?? null;
  const triggerKey = `${syncState?.pendingCount ?? 0}:${syncState?.inFlightCount ?? 0}:${syncState?.lastSyncAt ?? ""}:${syncState?.phase ?? ""}`;

  useEffect(() => {
    if (!documentId) return;
    let cancelled = false;
    void (async () => {
      const mutations = outboxStore ? await outboxStore.listMutations() : [];
      if (cancelled) return;
      if (hasUnconfirmedCreateMutation(mutations, documentId)) {
        markPendingCreate(documentId);
        return;
      }
      if (!isPendingCreate(documentId)) return;
      if (!replicaStore) {
        // Without a replica there is no durable proof of an unconfirmed create; never gate forever.
        clearPendingCreate(documentId);
        return;
      }
      const entity = await replicaStore.getEntity("document", documentId);
      if (cancelled) return;
      // No queued create plus a materialized replica row means the create settled (server
      // acknowledged => syncSeq > 0) or it terminally failed/was cancelled. Either way the
      // pending gate must lift so a real 404 can surface; only an absent replica row stays gated.
      if (entity) clearPendingCreate(documentId);
    })();
    return () => {
      cancelled = true;
    };
  }, [documentId, outboxStore, replicaStore, triggerKey]);

  return useSyncExternalStore(
    subscribePendingCreate,
    () => (documentId ? isPendingCreate(documentId) : false),
    () => false,
  );
}
