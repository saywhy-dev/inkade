import {
  stripLeadingDuplicateTitle,
  type DocumentId,
  type DocumentRecord,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useInkadeClient,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import type { SyncEngine } from "@inkade/sync-engine";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { dispatchKeepaliveDocumentUpdate } from "../../lib/api.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import {
  clearStoredEmergencyArticleDraft,
  readStoredEmergencyArticleDraft,
  writeStoredEmergencyArticleDraft,
  type StoredEmergencyArticleDraft,
} from "../shell/unload-draft-persistence.ts";
import { isSyncOfflineNow } from "./document-mutation-helpers.ts";
import type { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";

export interface UseDocumentEmergencyDraftLifecycleOptions {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly isReadOnly: boolean;
  readonly isDirty: boolean;
  readonly hasConflict: boolean;
  readonly canonicalEditorBody: string;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">
  >;
  readonly saveMutation: ReturnType<typeof useDocumentDetailMutations>["saveMutation"];
  readonly cancelDebouncedAutosave: () => void;
}

interface UnloadSnapshotContext {
  readonly doc: DocumentRecord | null;
  readonly documentId?: DocumentId | undefined;
  readonly isReadOnly: boolean;
  readonly hasConflict: boolean;
  readonly canonicalEditorBody: string;
  readonly isDirty: boolean;
}

function replayEmergencyDraftOnline(args: {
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
        clearStoredEmergencyArticleDraft(workspaceScope, documentId);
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
      clearStoredEmergencyArticleDraft(workspaceScope, documentId);
      onMarkSynced(emergency.contentMarkdown);
    });
}

function dispatchArticleUnloadBackup(args: {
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
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">
  >;
}): void {
  const {
    client, engine, queryClient, workspaceScope, currentDoc, currentDocId,
    cleanBody, flushedMarkdown, latestDraftRef, lastCleanServerBodyRef, setIsDirty, setAutosaveStatus,
  } = args;

  writeStoredEmergencyArticleDraft(workspaceScope, {
    documentId: currentDocId,
    baseVersion: currentDoc.version,
    cleanMarkdown: cleanBody,
    contentMarkdown: flushedMarkdown,
    updatedAt: new Date().toISOString(),
  });

  const enqueueToSyncEngine = (): void => {
    if (!engine) return;
    engine.enqueueDraftContent({
      documentId: currentDocId,
      baseVersion: currentDoc.version,
      contentMarkdown: flushedMarkdown,
    });
    void engine.flushLocalDraftsNow().catch(() => undefined);
  };

  if (!isSyncOfflineNow(engine)) {
    const keepaliveResult = dispatchKeepaliveDocumentUpdate(client, {
      documentId: currentDocId,
      contentMarkdown: flushedMarkdown,
      expectedVersion: currentDoc.version,
    });
    if (keepaliveResult.dispatched) {
      void keepaliveResult.promise
        .then((updated) => {
          clearStoredEmergencyArticleDraft(workspaceScope, currentDocId);
          queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
          if (latestDraftRef.current === flushedMarkdown) {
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

function useEmergencyDraftRecoveryEffects(args: {
  readonly options: UseDocumentEmergencyDraftLifecycleOptions;
  readonly client: InkadeClient;
  readonly engine: SyncEngine | null | undefined;
  readonly queryClient: QueryClient;
  readonly workspaceScope: string;
  readonly recoveredEmergencyKeyRef: React.MutableRefObject<string | null>;
  readonly recoveredCommittedMarkdownRef: React.MutableRefObject<string | null>;
  readonly wroteEmergencyThisMountRef: React.MutableRefObject<boolean>;
}): void {
  const {
    options, client, engine, queryClient, workspaceScope,
    recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
  } = args;
  const {
    documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody,
    latestDraftRef, lastCleanServerBodyRef, setDraftMarkdown, setIsDirty, setAutosaveStatus, saveMutation,
  } = options;

  useEffect(() => {
    if (recoveredCommittedMarkdownRef.current !== null && canonicalEditorBody === recoveredCommittedMarkdownRef.current) {
      recoveredCommittedMarkdownRef.current = null;
    }
    if (doc && documentId && doc.kind !== "outline" && !wroteEmergencyThisMountRef.current) {
      const emergency = readStoredEmergencyArticleDraft(workspaceScope, doc.id);
      if (emergency && emergency.contentMarkdown === canonicalEditorBody) {
        clearStoredEmergencyArticleDraft(workspaceScope, doc.id);
        if (isDirty && latestDraftRef.current === canonicalEditorBody) {
          lastCleanServerBodyRef.current = canonicalEditorBody;
          setIsDirty(false);
          setAutosaveStatus("saved");
        }
        return;
      }
      if (emergency && !isDirty && !hasConflict) {
        lastCleanServerBodyRef.current = canonicalEditorBody;
        latestDraftRef.current = emergency.contentMarkdown;
        setDraftMarkdown(emergency.contentMarkdown);
        setIsDirty(true);
        setAutosaveStatus("unsaved");
        return;
      }
    }
    if (recoveredCommittedMarkdownRef.current !== null && latestDraftRef.current === recoveredCommittedMarkdownRef.current) {
      return;
    }
    if (!doc || isDirty || hasConflict || (!documentId && doc.version === 0)) return;
    const divergedBeforeDirtyFlag =
      lastCleanServerBodyRef.current !== null &&
      latestDraftRef.current !== lastCleanServerBodyRef.current &&
      latestDraftRef.current !== canonicalEditorBody;
    if (divergedBeforeDirtyFlag) return;
    lastCleanServerBodyRef.current = canonicalEditorBody;
    latestDraftRef.current = canonicalEditorBody;
    setDraftMarkdown(canonicalEditorBody);
  }, [canonicalEditorBody, doc, documentId, hasConflict, isDirty, lastCleanServerBodyRef, latestDraftRef, recoveredCommittedMarkdownRef, setAutosaveStatus, setDraftMarkdown, setIsDirty, workspaceScope, wroteEmergencyThisMountRef]);

  useEffect(() => {
    if (!doc || doc.kind === "outline" || !documentId || isReadOnly || hasConflict || wroteEmergencyThisMountRef.current) return;
    const emergency = readStoredEmergencyArticleDraft(workspaceScope, documentId);
    if (!emergency) return;
    if (emergency.contentMarkdown === canonicalEditorBody) {
      clearStoredEmergencyArticleDraft(workspaceScope, documentId);
      return;
    }
    const recoveryKey = `${documentId}:${emergency.updatedAt}:${doc.version}`;
    if (recoveredEmergencyKeyRef.current === recoveryKey) return;

    const markSynced = (body: string) => {
      if (latestDraftRef.current === emergency.contentMarkdown) {
        lastCleanServerBodyRef.current = body;
        setIsDirty(false);
        setAutosaveStatus("saved");
      }
    };
    const resetRecovery = () => {
      recoveredEmergencyKeyRef.current = null;
      recoveredCommittedMarkdownRef.current = null;
    };

    if (isSyncOfflineNow(engine)) {
      if (!engine) return;
      recoveredEmergencyKeyRef.current = recoveryKey;
      recoveredCommittedMarkdownRef.current = emergency.contentMarkdown;
      void saveMutation
        .mutateAsync({ targetDocId: documentId, markdown: emergency.contentMarkdown, expectedVersion: doc.version, silent: true })
        .then(async () => {
          await engine.flushLocalDraftsNow();
          clearStoredEmergencyArticleDraft(workspaceScope, documentId);
          markSynced(emergency.contentMarkdown);
        })
        .catch(resetRecovery);
      return;
    }

    recoveredEmergencyKeyRef.current = recoveryKey;
    recoveredCommittedMarkdownRef.current = emergency.contentMarkdown;
    void replayEmergencyDraftOnline({
      client, queryClient, workspaceScope, documentId, doc, emergency,
      saveMutateAsync: saveMutation.mutateAsync, onMarkSynced: markSynced,
    }).catch(resetRecovery);
  }, [canonicalEditorBody, client, doc, documentId, engine, hasConflict, isReadOnly, lastCleanServerBodyRef, latestDraftRef, queryClient, recoveredCommittedMarkdownRef, recoveredEmergencyKeyRef, saveMutation, setAutosaveStatus, setIsDirty, workspaceScope, wroteEmergencyThisMountRef]);
}

export function useDocumentEmergencyDraftLifecycle(
  options: UseDocumentEmergencyDraftLifecycleOptions,
): void {
  const {
    documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody,
    latestDraftRef, lastCleanServerBodyRef, editorRef, setIsDirty, setAutosaveStatus, cancelDebouncedAutosave,
  } = options;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);

  const unloadCtxRef = useRef<UnloadSnapshotContext>({
    doc, documentId, isReadOnly, hasConflict, canonicalEditorBody, isDirty,
  });
  useLayoutEffect(() => {
    unloadCtxRef.current = { doc, documentId, isReadOnly, hasConflict, canonicalEditorBody, isDirty };
  }, [canonicalEditorBody, doc, documentId, hasConflict, isDirty, isReadOnly]);

  const lastUnloadFlushSignatureRef = useRef<string | null>(null);
  const recoveredEmergencyKeyRef = useRef<string | null>(null);
  const recoveredCommittedMarkdownRef = useRef<string | null>(null);
  const wroteEmergencyThisMountRef = useRef(false);

  useEffect(() => {
    lastUnloadFlushSignatureRef.current = null;
    recoveredEmergencyKeyRef.current = null;
    recoveredCommittedMarkdownRef.current = null;
    wroteEmergencyThisMountRef.current = false;
  }, [documentId]);

  useEmergencyDraftRecoveryEffects({
    options, client, engine: syncCtx?.engine, queryClient, workspaceScope,
    recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
  });

  const flushArticleDraftOnUnload = useCallback((): void => {
    const { doc: currentDoc, documentId: currentDocId, isReadOnly: currentReadOnly, hasConflict: currentHasConflict, canonicalEditorBody: currentCanonicalBody, isDirty: currentDirty } = unloadCtxRef.current;
    if (!currentDoc || !currentDocId || currentDoc.kind === "outline" || currentReadOnly || currentHasConflict) return;
    const cleanBody = lastCleanServerBodyRef.current ?? currentCanonicalBody;
    const hasPendingEditorChanges = editorRef.current?.hasPendingChanges?.() ?? false;
    const hasSyncDraftDivergence = lastCleanServerBodyRef.current !== null && latestDraftRef.current !== lastCleanServerBodyRef.current;
    if (!currentDirty && !hasPendingEditorChanges && !hasSyncDraftDivergence) return;
    const flushedMarkdown = editorRef.current ? editorRef.current.flushMarkdown() : latestDraftRef.current;
    if (flushedMarkdown === cleanBody) return;
    const signature = `${currentDocId}:${currentDoc.version}:${flushedMarkdown}`;
    if (lastUnloadFlushSignatureRef.current === signature) return;
    lastUnloadFlushSignatureRef.current = signature;

    cancelDebouncedAutosave();
    latestDraftRef.current = flushedMarkdown;
    wroteEmergencyThisMountRef.current = true;
    dispatchArticleUnloadBackup({
      client, engine: syncCtx?.engine, queryClient, workspaceScope, currentDoc, currentDocId,
      cleanBody, flushedMarkdown, latestDraftRef, lastCleanServerBodyRef, setIsDirty, setAutosaveStatus,
    });
  }, [cancelDebouncedAutosave, client, editorRef, lastCleanServerBodyRef, latestDraftRef, queryClient, setAutosaveStatus, setIsDirty, syncCtx?.engine, workspaceScope]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleUnloadFlush = (): void => flushArticleDraftOnUnload();
    const handleVisibilityChange = (): void => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "hidden") flushArticleDraftOnUnload();
      else lastUnloadFlushSignatureRef.current = null;
    };
    const handlePageShow = (): void => {
      lastUnloadFlushSignatureRef.current = null;
    };
    window.addEventListener("beforeunload", handleUnloadFlush);
    window.addEventListener("pagehide", handleUnloadFlush);
    window.addEventListener("pageshow", handlePageShow);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("beforeunload", handleUnloadFlush);
      window.removeEventListener("pagehide", handleUnloadFlush);
      window.removeEventListener("pageshow", handlePageShow);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [flushArticleDraftOnUnload]);
}
