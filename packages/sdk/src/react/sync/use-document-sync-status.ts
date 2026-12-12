import type { DocumentId } from "@inkade/core";
import { useMemo } from "react";
import { useOptionalSyncEngine, useSyncEngineState } from "../sync-provider.tsx";
import {
  deriveDocumentSyncStatus,
  type DocumentAutosaveStatus,
  type DocumentSyncStatusSnapshot,
} from "./document-sync-status.ts";
import { useDocumentOutboxState } from "./sync-outbox-hooks.ts";
import type { DocumentMutationAckTracker } from "./use-document-mutation-ack-tracker.ts";

export interface UseDocumentSyncStatusOptions {
  readonly documentId?: DocumentId | null | undefined;
  readonly isDirty?: boolean | undefined;
  readonly autosaveStatus?: DocumentAutosaveStatus | undefined;
  readonly hasConflict?: boolean | undefined;
  readonly localOnly?: boolean | undefined;
  readonly mutationAck?: DocumentMutationAckTracker | undefined;
}

/**
 * Single source of truth for the current document's save/sync state. It reads only
 * document-scoped outbox records and the local save ack guard, never the global sync counters.
 */
export function useDocumentSyncStatus(options: UseDocumentSyncStatusOptions): DocumentSyncStatusSnapshot {
  const syncCtx = useOptionalSyncEngine();
  const syncState = useSyncEngineState();
  const outbox = useDocumentOutboxState(options.documentId ?? null);
  const documentId = options.documentId ?? null;
  const ackState = documentId && options.mutationAck ? options.mutationAck.get(documentId) : null;

  return useMemo(
    () =>
      deriveDocumentSyncStatus({
        documentId,
        isDirty: options.isDirty,
        autosaveStatus: options.autosaveStatus,
        hasConflict: options.hasConflict,
        online: syncState?.online ?? syncCtx?.engine?.getState().online ?? true,
        localOnly: options.localOnly,
        isLoading: outbox.isLoading,
        mutations: outbox.mutations,
        deadLetters: outbox.deadLetters,
        latestMutationId: ackState?.latestMutationId,
        lastAppliedMutationId: ackState?.lastAppliedMutationId,
      }),
    [
      ackState?.lastAppliedMutationId,
      ackState?.latestMutationId,
      documentId,
      options.autosaveStatus,
      options.hasConflict,
      options.isDirty,
      options.localOnly,
      outbox.deadLetters,
      outbox.isLoading,
      outbox.mutations,
      syncCtx?.engine,
      syncState?.online,
    ],
  );
}
