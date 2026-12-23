import {
  stripLeadingDuplicateTitle,
  type DocumentId,
  type DocumentRecord,
  type DocumentAutosaveStatus,
} from "@inkade/core";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import { isOfflineOrNetworkFailure } from "@inkade/client-runtime";
import type { SyncEngine } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { dispatchKeepaliveDocumentUpdate } from "../../lib/api.ts";
import type { StoredEmergencyArticleDraft } from "../shell/unload-draft/article-storage.ts";
import {
  clearWebArticleEmergencyDraftIfUnchanged,
  readWebArticleEmergencyDraft,
  writeWebArticleEmergencyDraft,
} from "../shell/web-draft-safety-store.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
import type { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";

export function replayEmergencyDraftOnline(args: {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly workspaceScope: string;
  readonly documentId: DocumentId;
  readonly doc: DocumentRecord;
  readonly emergency: StoredEmergencyArticleDraft;
  readonly saveMutateAsync: ReturnType<typeof useDocumentDetailMutations>["saveMutation"]["mutateAsync"];
  readonly onMarkSynced: (body: string) => void;
}): Promise<void> {
  const { client, queryClient, workspaceScope, documentId, doc, emergency, saveMutateAsync, onMarkSynced } = args;
  return client.documents
    .get(documentId)
    .catch(() => doc)
    .then(async (latest) => {
      const latestBody = stripLeadingDuplicateTitle(latest.contentMarkdown, latest.title);
      if (latestBody === emergency.contentMarkdown || latest.contentMarkdown === emergency.contentMarkdown) {
        clearWebArticleEmergencyDraftIfUnchanged(workspaceScope, documentId, emergency);
        queryClient.setQueryData(inkadeQueryKeys.document(latest.id), latest);
        onMarkSynced(latestBody);
        return;
      }
      const expectedVersion = latestBody === emergency.cleanMarkdown ? latest.version : emergency.baseVersion;
      await saveMutateAsync({
        targetDocId: documentId,
        markdown: emergency.contentMarkdown,
        expectedVersion,
        silent: true,
      });
      clearWebArticleEmergencyDraftIfUnchanged(workspaceScope, documentId, emergency);
      onMarkSynced(emergency.contentMarkdown);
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
