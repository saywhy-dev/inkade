import type { DocumentId, DocumentRecord } from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import { DraftSafetyController, type InkadeClient, type PlatformSuspendReason } from "@inkade/sdk";
import { useInkadeClient, useOptionalSyncEngine } from "@inkade/sdk/react";
import type { SyncEngine } from "@inkade/sync-engine";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
import {
  clearStoredEmergencyArticleDraft,
  clearStoredEmergencyArticleDraftIfUnchanged,
  createEmergencyArticleDraftStorageAdapter,
  readStoredEmergencyArticleDraft,
  type StoredEmergencyArticleDraft,
} from "../shell/unload-draft-persistence.ts";
import {
  clearConflictedEmergencyDraftMarker,
  readConflictedEmergencyDraftMarker,
  scheduleConflictResolutionUi,
  writeConflictedEmergencyDraftMarker,
} from "./emergency-draft-markers.ts";
import { dispatchArticleUnloadBackup, replayEmergencyDraftOnline } from "./emergency-draft-replay.ts";
import type { DocumentConflictState } from "./useDocumentSaveAndOutlineMutations.ts";
import type { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";

export interface RestorableConflictEmergencyDraft {
  readonly contentMarkdown: string;
  readonly serverDoc: DocumentRecord;
}

export function readRestorableConflictEmergencyDraft(
  workspaceScope: string,
  documentId: DocumentId,
): RestorableConflictEmergencyDraft | null {
  const emergency = readStoredEmergencyArticleDraft(workspaceScope, documentId);
  const marker = readConflictedEmergencyDraftMarker(workspaceScope, documentId);
  if (!emergency || !marker) return null;
  return { contentMarkdown: emergency.contentMarkdown, serverDoc: marker.serverDoc };
}

export interface UseDocumentEmergencyDraftLifecycleOptions {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly isReadOnly: boolean;
  readonly isDirty: boolean;
  readonly hasConflict: boolean;
  readonly conflictServerDoc?: DocumentRecord | null | undefined;
  readonly canonicalEditorBody: string;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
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
  readonly conflictServerDoc: DocumentRecord | null;
  readonly canonicalEditorBody: string;
  readonly isDirty: boolean;
}

function applyEmergencyDraftSnapshot(args: {
  readonly documentId: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly isDirty: boolean;
  readonly hasConflict: boolean;
  readonly canonicalEditorBody: string;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">>;
  readonly workspaceScope: string;
  readonly recoveredEmergencyKeyRef: React.MutableRefObject<string | null>;
  readonly recoveredCommittedMarkdownRef: React.MutableRefObject<string | null>;
  readonly wroteEmergencyThisMountRef: React.MutableRefObject<boolean>;
}): void {
  const {
    documentId, doc, isDirty, hasConflict, canonicalEditorBody,
    latestDraftRef, lastCleanServerBodyRef, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
    workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
  } = args;

  if (recoveredCommittedMarkdownRef.current !== null && canonicalEditorBody === recoveredCommittedMarkdownRef.current) {
    recoveredCommittedMarkdownRef.current = null;
  }
  if (doc && documentId && doc.kind !== "outline" && !wroteEmergencyThisMountRef.current) {
    const emergency = readStoredEmergencyArticleDraft(workspaceScope, doc.id);
    const conflictMarker = readConflictedEmergencyDraftMarker(workspaceScope, doc.id);
    if (emergency && emergency.contentMarkdown === canonicalEditorBody) {
      clearStoredEmergencyArticleDraft(workspaceScope, doc.id);
      clearConflictedEmergencyDraftMarker(workspaceScope, doc.id);
      if (isDirty && latestDraftRef.current === canonicalEditorBody) {
        lastCleanServerBodyRef.current = canonicalEditorBody;
        setIsDirty(false);
        setAutosaveStatus("saved");
      }
      return;
    }
    if (emergency && conflictMarker && latestDraftRef.current !== emergency.contentMarkdown) {
      lastCleanServerBodyRef.current = canonicalEditorBody;
      latestDraftRef.current = emergency.contentMarkdown;
      setDraftMarkdown(emergency.contentMarkdown);
      setIsDirty(true);
      setAutosaveStatus("unsaved");
      scheduleConflictResolutionUi(setConflict, conflictMarker.serverDoc);
      recoveredEmergencyKeyRef.current = `${documentId}:${emergency.updatedAt}:${doc.version}`;
      recoveredCommittedMarkdownRef.current = emergency.contentMarkdown;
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
}

function replayPersistedEmergencyDraft(args: {
  readonly documentId: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly isReadOnly: boolean;
  readonly hasConflict: boolean;
  readonly canonicalEditorBody: string;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">>;
  readonly workspaceScope: string;
  readonly recoveredEmergencyKeyRef: React.MutableRefObject<string | null>;
  readonly recoveredCommittedMarkdownRef: React.MutableRefObject<string | null>;
  readonly wroteEmergencyThisMountRef: React.MutableRefObject<boolean>;
  readonly engine: SyncEngine | null | undefined;
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly saveMutation: ReturnType<typeof useDocumentDetailMutations>["saveMutation"];
}): void {
  const {
    documentId, doc, isReadOnly, hasConflict, canonicalEditorBody,
    latestDraftRef, lastCleanServerBodyRef, editorRef,
    setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
    workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
    engine, client, queryClient, saveMutation,
  } = args;

  if (!doc || doc.kind === "outline" || !documentId || isReadOnly || wroteEmergencyThisMountRef.current) return;
  const emergency = readStoredEmergencyArticleDraft(workspaceScope, documentId);
  if (!emergency) return;
  const conflictMarker = readConflictedEmergencyDraftMarker(workspaceScope, documentId);
  if (conflictMarker) {
    const editorBody = editorRef.current?.flushMarkdown?.() ?? latestDraftRef.current;
    const editorShowsCanonical = editorBody.trimEnd() === canonicalEditorBody.trimEnd();
    if (editorBody !== emergency.contentMarkdown && editorShowsCanonical) {
      setConflict(null);
      lastCleanServerBodyRef.current = canonicalEditorBody;
      latestDraftRef.current = emergency.contentMarkdown;
      setDraftMarkdown(emergency.contentMarkdown);
      setIsDirty(true);
      setAutosaveStatus("unsaved");
      scheduleConflictResolutionUi(setConflict, conflictMarker.serverDoc);
    }
    return;
  }
  if (hasConflict) return;
  if (emergency.contentMarkdown === canonicalEditorBody) {
    clearStoredEmergencyArticleDraft(workspaceScope, documentId);
    clearConflictedEmergencyDraftMarker(workspaceScope, documentId);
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
        if (wroteEmergencyThisMountRef.current) return;
        const cleared = clearStoredEmergencyArticleDraftIfUnchanged(workspaceScope, documentId, emergency);
        if (cleared) {
          clearConflictedEmergencyDraftMarker(workspaceScope, documentId);
        }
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
  })
    .then(() => {
      // Only discard the recoverable local copy after the server accepted the replay and no newer
      // emergency snapshot superseded it. A failed replay keeps both the draft and conflict marker.
      if (wroteEmergencyThisMountRef.current) return;
      const cleared = clearStoredEmergencyArticleDraftIfUnchanged(workspaceScope, documentId, emergency);
      if (cleared) {
        clearConflictedEmergencyDraftMarker(workspaceScope, documentId);
      }
    })
    .catch(resetRecovery);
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
    latestDraftRef, lastCleanServerBodyRef, editorRef, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus, saveMutation,
  } = options;

  useEffect(() => {
    applyEmergencyDraftSnapshot({
      documentId, doc, isDirty, hasConflict, canonicalEditorBody,
      latestDraftRef, lastCleanServerBodyRef, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
      workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
    });
  }, [canonicalEditorBody, doc, documentId, hasConflict, isDirty, lastCleanServerBodyRef, latestDraftRef, recoveredCommittedMarkdownRef, recoveredEmergencyKeyRef, setAutosaveStatus, setConflict, setDraftMarkdown, setIsDirty, workspaceScope, wroteEmergencyThisMountRef]);

  useEffect(() => {
    replayPersistedEmergencyDraft({
      documentId, doc, isReadOnly, hasConflict, canonicalEditorBody,
      latestDraftRef, lastCleanServerBodyRef, editorRef,
      setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
      workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
      engine, client, queryClient, saveMutation,
    });
  }, [canonicalEditorBody, client, doc, documentId, editorRef, engine, hasConflict, isReadOnly, lastCleanServerBodyRef, latestDraftRef, queryClient, recoveredCommittedMarkdownRef, recoveredEmergencyKeyRef, saveMutation, setAutosaveStatus, setConflict, setDraftMarkdown, setIsDirty, workspaceScope, wroteEmergencyThisMountRef]);
}

export function useDocumentEmergencyDraftLifecycle(
  options: UseDocumentEmergencyDraftLifecycleOptions,
): void {
  const {
    documentId, doc, isReadOnly, isDirty, hasConflict, conflictServerDoc, canonicalEditorBody,
    latestDraftRef, lastCleanServerBodyRef, editorRef, setIsDirty, setAutosaveStatus, cancelDebouncedAutosave,
  } = options;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);

  const unloadCtxRef = useRef<UnloadSnapshotContext>({
    doc, documentId, isReadOnly, hasConflict, conflictServerDoc: conflictServerDoc ?? null, canonicalEditorBody, isDirty,
  });
  useLayoutEffect(() => {
    unloadCtxRef.current = { doc, documentId, isReadOnly, hasConflict, conflictServerDoc: conflictServerDoc ?? null, canonicalEditorBody, isDirty };
  }, [canonicalEditorBody, conflictServerDoc, doc, documentId, hasConflict, isDirty, isReadOnly]);

  const lastUnloadFlushSignatureRef = useRef<string | null>(null);
  const recoveredEmergencyKeyRef = useRef<string | null>(null);
  const recoveredCommittedMarkdownRef = useRef<string | null>(null);
  const wroteEmergencyThisMountRef = useRef(false);

  const draftSafetyRef = useRef<DraftSafetyController<StoredEmergencyArticleDraft> | null>(null);
  const createDraftSafetyController = useCallback(
    () =>
      new DraftSafetyController<StoredEmergencyArticleDraft>({
        storage: createEmergencyArticleDraftStorageAdapter(workspaceScope),
        onFlushError: () => {
          setIsDirty(true);
          setAutosaveStatus("unsaved");
        },
      }),
    [setAutosaveStatus, setIsDirty, workspaceScope],
  );

  useEffect(() => {
    const controller = createDraftSafetyController();
    draftSafetyRef.current = controller;
    return () => {
      controller.dispose();
      if (draftSafetyRef.current === controller) {
        draftSafetyRef.current = null;
      }
    };
  }, [createDraftSafetyController]);

  useEffect(() => {
    lastUnloadFlushSignatureRef.current = null;
    recoveredEmergencyKeyRef.current = null;
    recoveredCommittedMarkdownRef.current = null;
    wroteEmergencyThisMountRef.current = false;
  }, [documentId]);

  useEffect(() => {
    const controller = draftSafetyRef.current;
    if (!documentId || isDirty || !controller) return;
    void controller
      .markClean("document", documentId, undefined, { deletePersisted: false })
      .catch((error: unknown) => {
        console.warn("[draft-safety] markClean sync failed", error);
      });
  }, [createDraftSafetyController, documentId, isDirty]);

  useEmergencyDraftRecoveryEffects({
    options, client, engine: syncCtx?.engine, queryClient, workspaceScope,
    recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
  });

  const flushArticleDraftOnUnload = useCallback((suspendReason: PlatformSuspendReason = "pagehide"): void => {
    const { doc: currentDoc, documentId: currentDocId, isReadOnly: currentReadOnly, hasConflict: currentHasConflict, conflictServerDoc: currentConflictServerDoc, canonicalEditorBody: currentCanonicalBody, isDirty: currentDirty } = unloadCtxRef.current;
    if (!currentDoc || !currentDocId || currentDoc.kind === "outline" || currentReadOnly) return;
    const cleanBody = lastCleanServerBodyRef.current ?? currentCanonicalBody;
    const hasPendingEditorChanges = editorRef.current?.hasPendingChanges?.() ?? false;
    const hasSyncDraftDivergence = lastCleanServerBodyRef.current !== null && latestDraftRef.current !== lastCleanServerBodyRef.current;
    if (!currentDirty && !hasPendingEditorChanges && !hasSyncDraftDivergence && !currentHasConflict) return;
    const flushedMarkdown = editorRef.current ? editorRef.current.flushMarkdown() : latestDraftRef.current;
    if (!currentHasConflict && flushedMarkdown === cleanBody) return;
    if (currentHasConflict && flushedMarkdown === currentCanonicalBody) return;
    const signature = `${currentDocId}:${currentDoc.version}:${flushedMarkdown}`;
    if (lastUnloadFlushSignatureRef.current === signature) return;
    lastUnloadFlushSignatureRef.current = signature;

    cancelDebouncedAutosave();
    latestDraftRef.current = flushedMarkdown;
    wroteEmergencyThisMountRef.current = true;
    const draftPayload: StoredEmergencyArticleDraft = {
      documentId: currentDocId,
      baseVersion: currentDoc.version,
      cleanMarkdown: cleanBody,
      contentMarkdown: flushedMarkdown,
      updatedAt: new Date().toISOString(),
    };
    let transientController: DraftSafetyController<StoredEmergencyArticleDraft> | null = null;
    const controller = draftSafetyRef.current ?? (transientController = createDraftSafetyController());
    controller.markDirty({
      entityType: "document",
      entityId: currentDocId,
      payload: draftPayload,
    });
    const suspendPromise = controller.handlePlatformSuspend(suspendReason);
    const entryFailed = controller.getEntityState("document", currentDocId).status === "failed";
    if (entryFailed) {
      lastUnloadFlushSignatureRef.current = null;
    }
    void suspendPromise
      .then((summary) => {
        if (summary.failed > 0) {
          setIsDirty(true);
          setAutosaveStatus("unsaved");
        }
      })
      .catch((error: unknown) => {
        console.warn("[draft-safety] platform suspend flush failed", error);
        setIsDirty(true);
        setAutosaveStatus("unsaved");
      })
      .finally(() => {
        transientController?.dispose();
      });
    if (currentHasConflict) {
      writeConflictedEmergencyDraftMarker(workspaceScope, {
        documentId: currentDocId,
        baseVersion: currentDoc.version,
        serverDoc: currentConflictServerDoc ?? currentDoc,
        updatedAt: new Date().toISOString(),
      });
      return;
    }
    dispatchArticleUnloadBackup({
      client, engine: syncCtx?.engine, queryClient, workspaceScope, currentDoc, currentDocId,
      cleanBody, flushedMarkdown, latestDraftRef, lastCleanServerBodyRef,
      skipLocalWrite: true, localPersistFailed: entryFailed, setIsDirty, setAutosaveStatus,
    });
  }, [cancelDebouncedAutosave, client, createDraftSafetyController, editorRef, lastCleanServerBodyRef, latestDraftRef, queryClient, setAutosaveStatus, setIsDirty, syncCtx?.engine, workspaceScope]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleUnloadFlush = (): void => flushArticleDraftOnUnload("pagehide");
    const handleVisibilityChange = (): void => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "hidden") flushArticleDraftOnUnload("visibilitychange");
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
