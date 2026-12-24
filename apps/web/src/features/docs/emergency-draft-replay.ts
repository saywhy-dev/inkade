import {
  CORE_ENTITY_TYPES,
  sha256Hex,
  stripLeadingDuplicateTitle,
  type DocumentId,
  type DocumentRecord,
  type DocumentAutosaveStatus,
} from "@inkade/core";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import {
  isDocumentScopedMutation,
  isOfflineOrNetworkFailure,
  type SingleFlightSaveResult,
} from "@inkade/client-runtime";
import type { LocalOutboxStore, LocalReplicaStore, SyncEngine } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useEffect } from "react";
import { dispatchKeepaliveDocumentUpdate } from "../../lib/api.ts";
import type { StoredEmergencyArticleDraft } from "../shell/unload-draft/article-storage.ts";
import {
  clearWebArticleEmergencyDraftIfUnchanged,
  readWebArticleEmergencyDraft,
  writeWebArticleEmergencyDraft,
} from "../shell/web-draft-safety-store.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
import { clearConflictedEmergencyDraftMarker } from "./emergency-draft-markers.ts";
import type { SavePayload } from "./document-autosave-flight.ts";
import { isQueuedDocumentSaveResult } from "./useDocumentSaveAndOutlineMutations.ts";

export type EmergencyDraftReplayOutcome =
  | { readonly outcome: "already_synced"; readonly serverBody: string }
  | { readonly outcome: "conflict"; readonly latestDoc: DocumentRecord }
  | { readonly outcome: "saved"; readonly result: SingleFlightSaveResult<DocumentRecord> }
  | { readonly outcome: "queued"; readonly result: SingleFlightSaveResult<DocumentRecord> }
  | { readonly outcome: "failed"; readonly result: SingleFlightSaveResult<DocumentRecord> };

export function useEmergencyDraftOutboxAckCleanup(args: {
  readonly documentId: DocumentId | undefined;
  readonly workspaceScope: string;
  readonly engine: SyncEngine | null | undefined;
  readonly replicaStore: LocalReplicaStore | null | undefined;
  readonly outboxStore: LocalOutboxStore | null | undefined;
}): void {
  const { documentId, workspaceScope, engine, replicaStore, outboxStore } = args;
  useEffect(() => {
    if (!documentId || !engine || !replicaStore || !outboxStore) return;
    let cancelled = false;
    const initialState = engine.getState();
    let prevActiveCount = initialState.pendingCount + initialState.inFlightCount;

    const tryClearIfAckedAndMatched = async (): Promise<void> => {
      const emergency = readWebArticleEmergencyDraft(workspaceScope, documentId);
      if (!emergency || cancelled) return;
      const mutations = await outboxStore.listMutations();
      if (cancelled || mutations.some((m) => isDocumentScopedMutation(documentId, m))) return;
      const replicaEntity = await replicaStore.getEntity<DocumentRecord>("document", documentId);
      const replicaDoc = replicaEntity?.data;
      if (cancelled || !replicaDoc || typeof replicaDoc.contentMarkdown !== "string") return;
      const replicaBody = stripLeadingDuplicateTitle(replicaDoc.contentMarkdown, replicaDoc.title);
      const matchesEmergency =
        replicaBody === emergency.contentMarkdown ||
        replicaDoc.contentMarkdown === emergency.contentMarkdown ||
        sha256Hex(replicaBody) === sha256Hex(emergency.contentMarkdown);
      if (!matchesEmergency) return;
      const cleared = clearWebArticleEmergencyDraftIfUnchanged(
        workspaceScope,
        documentId,
        emergency,
      );
      if (cleared) {
        clearConflictedEmergencyDraftMarker(workspaceScope, documentId);
      }
    };

    const unsubscribeDelta = engine.subscribeReplicaDelta((delta) => {
      if (
        delta.upserts.some(
          (ref) => ref.entityType === CORE_ENTITY_TYPES.byKey.Document && ref.entityId === documentId,
        )
      ) {
        void tryClearIfAckedAndMatched();
      }
    });
    const unsubscribeState = engine.subscribe((nextState) => {
      const nextActiveCount = nextState.pendingCount + nextState.inFlightCount;
      const drained = nextActiveCount < prevActiveCount;
      prevActiveCount = nextActiveCount;
      if (drained) {
        void tryClearIfAckedAndMatched();
      }
    });
    return () => {
      cancelled = true;
      unsubscribeDelta();
      unsubscribeState();
    };
  }, [documentId, engine, outboxStore, replicaStore, workspaceScope]);
}

export function replayEmergencyDraftOnline(args: {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly documentId: DocumentId;
  readonly doc: DocumentRecord;
  readonly emergency: StoredEmergencyArticleDraft;
  readonly enqueueSave: (payload: SavePayload) => Promise<SingleFlightSaveResult<DocumentRecord>>;
}): Promise<EmergencyDraftReplayOutcome> {
  const { client, queryClient, documentId, doc, emergency, enqueueSave } = args;
  return client.documents
    .get(documentId)
    .catch(() => doc)
    .then(async (latest) => {
      const latestBody = stripLeadingDuplicateTitle(latest.contentMarkdown, latest.title);
      if (latestBody === emergency.contentMarkdown || latest.contentMarkdown === emergency.contentMarkdown) {
        queryClient.setQueryData(inkadeQueryKeys.document(latest.id), latest);
        return { outcome: "already_synced", serverBody: latestBody } as const;
      }
      if (latest.version > emergency.baseVersion && latestBody !== emergency.cleanMarkdown) {
        return { outcome: "conflict", latestDoc: latest } as const;
      }
      const expectedVersion = latestBody === emergency.cleanMarkdown ? latest.version : emergency.baseVersion;
      const result = await enqueueSave({
        targetDocId: documentId,
        markdown: emergency.contentMarkdown,
        expectedVersion,
        baseCleanMarkdown: emergency.cleanMarkdown,
        strictExpectedVersion: true,
        silent: true,
      });
      if (!result.ok) {
        return { outcome: "failed", result } as const;
      }
      if (isQueuedDocumentSaveResult(result.value)) {
        return { outcome: "queued", result } as const;
      }
      return { outcome: "saved", result } as const;
    });
}

export function dispatchArticleUnloadBackup(args: {
  readonly client: InkadeClient;
  readonly engine: SyncEngine | null | undefined;
  readonly queryClient: QueryClient;
  readonly workspaceScope: string;
  readonly currentDoc: DocumentRecord;
  readonly currentDocId: DocumentId;
  readonly cleanBody: string;
  readonly flushedMarkdown: string;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly skipLocalWrite?: boolean | undefined;
  readonly localPersistFailed?: boolean | undefined;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<DocumentAutosaveStatus>
  >;
}): void {
  const {
    client, engine, queryClient, workspaceScope, currentDoc, currentDocId,
    cleanBody, flushedMarkdown, latestDraftRef, lastCleanServerBodyRef,
    skipLocalWrite, localPersistFailed, setIsDirty, setAutosaveStatus,
  } = args;

  let persistedOk = !localPersistFailed;
  if (!skipLocalWrite) {
    persistedOk = writeWebArticleEmergencyDraft(workspaceScope, {
      documentId: currentDocId,
      baseVersion: currentDoc.version,
      cleanMarkdown: cleanBody,
      contentMarkdown: flushedMarkdown,
      updatedAt: new Date().toISOString(),
    });
  }
  if (!persistedOk) {
    setIsDirty(true);
    setAutosaveStatus("unsaved");
  }

  const enqueueToSyncEngine = (): void => {
    if (!engine) return;
    engine.enqueueDraftContent({
      documentId: currentDocId,
      baseVersion: currentDoc.version,
      contentMarkdown: flushedMarkdown,
    });
    void engine.flushLocalDraftsNow().catch((err: unknown) => {
      console.warn("[emergency-draft-replay] SyncEngine flush failed", err);
      setIsDirty(true);
      setAutosaveStatus("unsaved");
    });
  };

  if (!isSyncOfflineNow(engine)) {
    const persistedSnapshot = persistedOk
      ? readWebArticleEmergencyDraft(workspaceScope, currentDocId)
      : null;
    const keepaliveResult = dispatchKeepaliveDocumentUpdate(client, {
      documentId: currentDocId,
      contentMarkdown: flushedMarkdown,
      expectedVersion: currentDoc.version,
    });
    if (keepaliveResult.dispatched) {
      void keepaliveResult.promise
        .then((updated) => {
          if (persistedSnapshot) {
            clearWebArticleEmergencyDraftIfUnchanged(workspaceScope, currentDocId, persistedSnapshot);
          }
          queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
          if (latestDraftRef.current === flushedMarkdown && !localPersistFailed) {
            lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(updated.contentMarkdown, updated.title);
            setIsDirty(false);
            setAutosaveStatus("saved");
          }
        })
        .catch((err) => {
          if (engine && isOfflineOrNetworkFailure(err, engine)) enqueueToSyncEngine();
        });
      return;
    }
  }
  enqueueToSyncEngine();
}
