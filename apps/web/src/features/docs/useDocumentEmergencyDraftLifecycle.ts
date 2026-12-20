import type { DocumentId, DocumentRecord } from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import { DraftSafetyController, type InkadeClient, type PlatformSuspendReason } from "@inkade/sdk";
import { useInkadeClient, useOptionalSyncEngine } from "@inkade/sdk/react";
import type { SyncEngine } from "@inkade/sync-engine";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef } from "react";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
import {
  clearStoredEmergencyArticleDraft,
  clearStoredEmergencyArticleDraftIfUnchanged,
  createEmergencyArticleDraftStorageAdapter,
  isPriorSessionEmergencyDraft,
  readStoredEmergencyArticleDraft,
  writeStoredEmergencyArticleDraft,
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
import { DOCUMENT_KINDS } from "@inkade/core";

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

const LARGE_DRAFT_THRESHOLD_BYTES = 200 * 1024;
const LARGE_DRAFT_THROTTLE_MS = 2_000;
const utf8Encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
let nextEmergencyMountEpoch = 0;

interface EmergencyDraftMountSession {
  readonly documentId: DocumentId;
  readonly sessionId: string;
  readonly mountEpoch: number;
}

function createEmergencyDraftMountSession(documentId: DocumentId): EmergencyDraftMountSession {
  const mountEpoch = ++nextEmergencyMountEpoch;
  const randomSuffix =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${mountEpoch}`;
  return {
    documentId,
    sessionId: `emg-${mountEpoch}-${randomSuffix}`,
    mountEpoch,
  };
}

function isLargeDraftPayload(markdown: string): boolean {
  if (markdown.length > LARGE_DRAFT_THRESHOLD_BYTES) return true;
  if (markdown.length * 3 <= LARGE_DRAFT_THRESHOLD_BYTES) return false;
  if (utf8Encoder) {
    return utf8Encoder.encode(markdown).byteLength > LARGE_DRAFT_THRESHOLD_BYTES;
  }
  return markdown.length * 2 > LARGE_DRAFT_THRESHOLD_BYTES;
}

function buildEmergencyDraftPayload(args: {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly cleanBody: string;
  readonly contentMarkdown: string;
  readonly session: EmergencyDraftMountSession;
}): StoredEmergencyArticleDraft {
  return {
    documentId: args.documentId,
    baseVersion: args.baseVersion,
    cleanMarkdown: args.cleanBody,
    contentMarkdown: args.contentMarkdown,
    updatedAt: new Date().toISOString(),
    sessionId: args.session.sessionId,
    mountEpoch: args.session.mountEpoch,
  };
}

export interface UseDocumentEmergencyDraftLifecycleOptions {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly isReadOnly: boolean;
  readonly isDirty: boolean;
  readonly hasConflict: boolean;
  readonly conflictServerDoc?: DocumentRecord | null | undefined;
  readonly canonicalEditorBody: string;
  readonly draftMarkdown: string;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastAckedServerVersionRef?:
    | React.MutableRefObject<{ readonly docId: DocumentId; readonly version: number } | null>
    | undefined;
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

interface CapturedDocSnapshot {
  readonly documentId: DocumentId;
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly hasConflict: boolean;
  readonly conflictServerDoc: DocumentRecord | null;
  readonly canonicalEditorBody: string;
  readonly cleanBody: string;
  readonly contentMarkdown: string;
  readonly isDirty: boolean;
  readonly session: EmergencyDraftMountSession;
}

function getOrCreateMountSession(
  sessionsByDoc: Map<DocumentId, EmergencyDraftMountSession>,
  documentId: DocumentId,
): EmergencyDraftMountSession {
  const existing = sessionsByDoc.get(documentId);
  if (existing) return existing;
  const created = createEmergencyDraftMountSession(documentId);
  sessionsByDoc.set(documentId, created);
  return created;
}

function applyEmergencyDraftSnapshot(args: {
  readonly documentId: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly isDirty: boolean;
  readonly hasConflict: boolean;
  readonly canonicalEditorBody: string;
  readonly activeSessionId: string | null;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastAckedServerVersionRef?:
    | React.MutableRefObject<{ readonly docId: DocumentId; readonly version: number } | null>
    | undefined;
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
    documentId, doc, isDirty, hasConflict, canonicalEditorBody, activeSessionId,
    latestDraftRef, lastCleanServerBodyRef, lastAckedServerVersionRef, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
    workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
  } = args;

  if (recoveredCommittedMarkdownRef.current !== null && canonicalEditorBody === recoveredCommittedMarkdownRef.current) {
    recoveredCommittedMarkdownRef.current = null;
  }
  if (doc && documentId && doc.kind !== DOCUMENT_KINDS.byKey.Outline && !wroteEmergencyThisMountRef.current) {
    const emergency = readStoredEmergencyArticleDraft(workspaceScope, doc.id);
    if (emergency && activeSessionId !== null && !isPriorSessionEmergencyDraft(emergency, activeSessionId)) {
      return;
    }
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
  const acked = lastAckedServerVersionRef?.current;
  if (acked && acked.docId === doc.id && doc.version < acked.version) return;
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
  readonly isDirty: boolean;
  readonly hasConflict: boolean;
  readonly canonicalEditorBody: string;
  readonly activeSession: EmergencyDraftMountSession | null;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastAckedServerVersionRef?:
    | React.MutableRefObject<{ readonly docId: DocumentId; readonly version: number } | null>
    | undefined;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">>;
  readonly workspaceScope: string;
  readonly recoveredEmergencyKeyRef: React.MutableRefObject<string | null>;
  readonly recoveredCommittedMarkdownRef: React.MutableRefObject<string | null>;
  readonly evaluatedReplayMountKeyRef: React.MutableRefObject<string | null>;
  readonly wroteEmergencyThisMountRef: React.MutableRefObject<boolean>;
  readonly engine: SyncEngine | null | undefined;
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly saveMutation: ReturnType<typeof useDocumentDetailMutations>["saveMutation"];
}): void {
  const {
    documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody, activeSession,
    latestDraftRef, lastCleanServerBodyRef, editorRef,
    setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
    workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, evaluatedReplayMountKeyRef, wroteEmergencyThisMountRef,
    engine, client, queryClient, saveMutation,
  } = args;

  if (!doc || doc.kind === DOCUMENT_KINDS.byKey.Outline || !documentId || isReadOnly || !activeSession || wroteEmergencyThisMountRef.current) return;
  const mountReplayKey = `${documentId}:${activeSession.mountEpoch}`;
  if (evaluatedReplayMountKeyRef.current === mountReplayKey) return;

  const emergency = readStoredEmergencyArticleDraft(workspaceScope, documentId);
  if (!emergency || !isPriorSessionEmergencyDraft(emergency, activeSession.sessionId)) {
    evaluatedReplayMountKeyRef.current = mountReplayKey;
    return;
  }

  const conflictMarker = readConflictedEmergencyDraftMarker(workspaceScope, documentId);
  if (conflictMarker) {
    evaluatedReplayMountKeyRef.current = mountReplayKey;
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
  if (hasConflict || isDirty) {
    evaluatedReplayMountKeyRef.current = mountReplayKey;
    return;
  }
  if (emergency.contentMarkdown === canonicalEditorBody) {
    evaluatedReplayMountKeyRef.current = mountReplayKey;
    clearStoredEmergencyArticleDraft(workspaceScope, documentId);
    clearConflictedEmergencyDraftMarker(workspaceScope, documentId);
    return;
  }
  const recoveryKey = `${documentId}:${emergency.updatedAt}:${doc.version}`;
  if (recoveredEmergencyKeyRef.current === recoveryKey) {
    evaluatedReplayMountKeyRef.current = mountReplayKey;
    return;
  }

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
    evaluatedReplayMountKeyRef.current = mountReplayKey;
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

  evaluatedReplayMountKeyRef.current = mountReplayKey;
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
  readonly activeSession: EmergencyDraftMountSession | null;
  readonly client: InkadeClient;
  readonly engine: SyncEngine | null | undefined;
  readonly queryClient: QueryClient;
  readonly workspaceScope: string;
  readonly recoveredEmergencyKeyRef: React.MutableRefObject<string | null>;
  readonly recoveredCommittedMarkdownRef: React.MutableRefObject<string | null>;
  readonly evaluatedReplayMountKeyRef: React.MutableRefObject<string | null>;
  readonly wroteEmergencyThisMountRef: React.MutableRefObject<boolean>;
}): void {
  const {
    options, activeSession, client, engine, queryClient, workspaceScope,
    recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, evaluatedReplayMountKeyRef, wroteEmergencyThisMountRef,
  } = args;
  const {
    documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody,
    latestDraftRef, lastCleanServerBodyRef, lastAckedServerVersionRef, editorRef, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus, saveMutation,
  } = options;

  useEffect(() => {
    applyEmergencyDraftSnapshot({
      documentId, doc, isDirty, hasConflict, canonicalEditorBody,
      activeSessionId: activeSession?.sessionId ?? null,
      latestDraftRef, lastCleanServerBodyRef, lastAckedServerVersionRef, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
      workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
    });
  }, [activeSession?.sessionId, canonicalEditorBody, doc, documentId, hasConflict, isDirty, lastAckedServerVersionRef, lastCleanServerBodyRef, latestDraftRef, recoveredCommittedMarkdownRef, recoveredEmergencyKeyRef, setAutosaveStatus, setConflict, setDraftMarkdown, setIsDirty, workspaceScope, wroteEmergencyThisMountRef]);

  useEffect(() => {
    replayPersistedEmergencyDraft({
      documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody, activeSession,
      latestDraftRef, lastCleanServerBodyRef, editorRef,
      setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
      workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, evaluatedReplayMountKeyRef, wroteEmergencyThisMountRef,
      engine, client, queryClient, saveMutation,
    });
  }, [activeSession, canonicalEditorBody, client, doc, documentId, editorRef, engine, evaluatedReplayMountKeyRef, hasConflict, isDirty, isReadOnly, lastCleanServerBodyRef, latestDraftRef, queryClient, recoveredCommittedMarkdownRef, recoveredEmergencyKeyRef, saveMutation, setAutosaveStatus, setConflict, setDraftMarkdown, setIsDirty, workspaceScope, wroteEmergencyThisMountRef]);
}

function flushDepartingEmergencyDraft(args: {
  readonly snapshot: CapturedDocSnapshot;
  readonly isUnmountingCurrentDoc: boolean;
  readonly workspaceScope: string;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly recoveredCommittedMarkdownRef: React.MutableRefObject<string | null>;
  readonly lastUnloadFlushSignatureRef: React.MutableRefObject<string | null>;
  readonly wroteEmergencyThisMountRef: React.MutableRefObject<boolean>;
}): void {
  const {
    snapshot, isUnmountingCurrentDoc, workspaceScope, editorRef, latestDraftRef,
    lastCleanServerBodyRef, recoveredCommittedMarkdownRef, lastUnloadFlushSignatureRef, wroteEmergencyThisMountRef,
  } = args;
  if (snapshot.doc.kind === DOCUMENT_KINDS.byKey.Outline || snapshot.isReadOnly) return;

  const cleanBody = isUnmountingCurrentDoc
    ? (lastCleanServerBodyRef.current ?? snapshot.cleanBody)
    : snapshot.cleanBody;
  const hasPendingEditorChanges = isUnmountingCurrentDoc && (editorRef.current?.hasPendingChanges?.() ?? false);
  const hasSyncDraftDivergence =
    isUnmountingCurrentDoc &&
    lastCleanServerBodyRef.current !== null &&
    latestDraftRef.current !== lastCleanServerBodyRef.current;
  if (!snapshot.isDirty && !hasPendingEditorChanges && !hasSyncDraftDivergence && !snapshot.hasConflict) {
    return;
  }

  const flushedMarkdown = isUnmountingCurrentDoc
    ? (editorRef.current ? editorRef.current.flushMarkdown() : (snapshot.isDirty ? snapshot.contentMarkdown : latestDraftRef.current))
    : snapshot.contentMarkdown;
  if (!snapshot.hasConflict && flushedMarkdown === cleanBody) return;
  if (snapshot.hasConflict && flushedMarkdown === snapshot.canonicalEditorBody) return;
  if (recoveredCommittedMarkdownRef.current !== null && flushedMarkdown === recoveredCommittedMarkdownRef.current) {
    return;
  }

  const signature = `${snapshot.documentId}:${snapshot.doc.version}:${flushedMarkdown}`;
  if (lastUnloadFlushSignatureRef.current === signature) return;
  lastUnloadFlushSignatureRef.current = signature;
  wroteEmergencyThisMountRef.current = true;

  const persistedOk = writeStoredEmergencyArticleDraft(
    workspaceScope,
    buildEmergencyDraftPayload({
      documentId: snapshot.documentId,
      baseVersion: snapshot.doc.version,
      cleanBody,
      contentMarkdown: flushedMarkdown,
      session: snapshot.session,
    }),
  );
  if (!persistedOk) {
    lastUnloadFlushSignatureRef.current = null;
    return;
  }
  if (snapshot.hasConflict) {
    writeConflictedEmergencyDraftMarker(workspaceScope, {
      documentId: snapshot.documentId,
      baseVersion: snapshot.doc.version,
      serverDoc: snapshot.conflictServerDoc ?? snapshot.doc,
      updatedAt: new Date().toISOString(),
    });
  }
}

function useDebouncedEmergencyDraftPersistence(args: {
  readonly options: UseDocumentEmergencyDraftLifecycleOptions;
  readonly activeSession: EmergencyDraftMountSession | null;
  readonly draftSafetyRef: React.MutableRefObject<DraftSafetyController<StoredEmergencyArticleDraft> | null>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastScheduledDraftSignatureRef: React.MutableRefObject<string | null>;
  readonly lastDraftPersistAtRef: React.MutableRefObject<number>;
  readonly largeThrottleTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  readonly pendingLargeDraftRef: React.MutableRefObject<{
    readonly documentId: DocumentId;
    readonly payload: StoredEmergencyArticleDraft;
  } | null>;
  readonly recoveredCommittedMarkdownRef: React.MutableRefObject<string | null>;
  readonly clearLargeThrottleTimer: () => void;
}): void {
  const {
    options, activeSession, draftSafetyRef, lastCleanServerBodyRef, lastScheduledDraftSignatureRef,
    lastDraftPersistAtRef, largeThrottleTimerRef, pendingLargeDraftRef, recoveredCommittedMarkdownRef, clearLargeThrottleTimer,
  } = args;
  const { documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody, draftMarkdown } = options;

  useEffect(() => {
    const controller = draftSafetyRef.current;
    if (!documentId || !controller) return;
    if (!isDirty && !hasConflict) {
      clearLargeThrottleTimer();
      lastScheduledDraftSignatureRef.current = null;
      void controller
        .markClean("document", documentId, undefined, { deletePersisted: false })
        .catch((error: unknown) => {
          console.warn("[draft-safety] markClean sync failed", error);
        });
      return;
    }
    if (!doc || doc.id !== documentId || doc.kind === DOCUMENT_KINDS.byKey.Outline || isReadOnly || !activeSession) return;
    const cleanBody = lastCleanServerBodyRef.current ?? canonicalEditorBody;
    if (!hasConflict && draftMarkdown === cleanBody) {
      clearLargeThrottleTimer();
      lastScheduledDraftSignatureRef.current = null;
      void controller
        .markClean("document", documentId, undefined, { deletePersisted: false })
        .catch((error: unknown) => {
          console.warn("[draft-safety] markClean sync failed", error);
        });
      return;
    }
    if (hasConflict && draftMarkdown === canonicalEditorBody) return;
    if (recoveredCommittedMarkdownRef.current !== null && draftMarkdown === recoveredCommittedMarkdownRef.current) {
      return;
    }

    const signature = `${documentId}:${doc.version}:${hasConflict ? 1 : 0}:${cleanBody}:${draftMarkdown}`;
    if (lastScheduledDraftSignatureRef.current === signature) return;
    lastScheduledDraftSignatureRef.current = signature;

    const payload = buildEmergencyDraftPayload({
      documentId,
      baseVersion: doc.version,
      cleanBody,
      contentMarkdown: draftMarkdown,
      session: activeSession,
    });
    if (isLargeDraftPayload(draftMarkdown) && lastDraftPersistAtRef.current > 0) {
      const elapsed = Date.now() - lastDraftPersistAtRef.current;
      if (elapsed < LARGE_DRAFT_THROTTLE_MS) {
        void controller.markClean("document", documentId, undefined, { deletePersisted: false });
        pendingLargeDraftRef.current = { documentId, payload };
        if (largeThrottleTimerRef.current === null) {
          const delay = Math.max(400, LARGE_DRAFT_THROTTLE_MS - elapsed);
          largeThrottleTimerRef.current = setTimeout(() => {
            largeThrottleTimerRef.current = null;
            const pending = pendingLargeDraftRef.current;
            pendingLargeDraftRef.current = null;
            const activeController = draftSafetyRef.current;
            if (!pending || !activeController) return;
            activeController.markDirty({
              entityType: "document",
              entityId: pending.documentId,
              payload: pending.payload,
              immediate: true,
            });
          }, delay);
        }
        return;
      }
    }

    clearLargeThrottleTimer();
    controller.markDirty({
      entityType: "document",
      entityId: documentId,
      payload,
    });
  }, [activeSession, canonicalEditorBody, clearLargeThrottleTimer, doc, documentId, draftMarkdown, draftSafetyRef, hasConflict, isDirty, isReadOnly, largeThrottleTimerRef, lastCleanServerBodyRef, lastDraftPersistAtRef, lastScheduledDraftSignatureRef, pendingLargeDraftRef, recoveredCommittedMarkdownRef]);
}

export function useDocumentEmergencyDraftLifecycle(
  options: UseDocumentEmergencyDraftLifecycleOptions,
): void {
  const {
    documentId, doc, isReadOnly, isDirty, hasConflict, conflictServerDoc, canonicalEditorBody, draftMarkdown,
    latestDraftRef, lastCleanServerBodyRef, editorRef, setIsDirty, setAutosaveStatus, cancelDebouncedAutosave,
  } = options;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);

  const renderedDocIdRef = useRef<DocumentId | undefined>(documentId);
  useInsertionEffect(() => {
    renderedDocIdRef.current = documentId;
  }, [documentId]);
  const activeSessionByDocRef = useRef(new Map<DocumentId, EmergencyDraftMountSession>());
  const activeSession = documentId ? getOrCreateMountSession(activeSessionByDocRef.current, documentId) : null;
  const capturedSnapshotsByDocRef = useRef(new Map<DocumentId, CapturedDocSnapshot>());
  const lastActiveDocIdRef = useRef<DocumentId | undefined>(documentId);

  const unloadCtxRef = useRef<UnloadSnapshotContext>({
    doc, documentId, isReadOnly, hasConflict, conflictServerDoc: conflictServerDoc ?? null, canonicalEditorBody, isDirty,
  });
  useLayoutEffect(() => {
    unloadCtxRef.current = { doc, documentId, isReadOnly, hasConflict, conflictServerDoc: conflictServerDoc ?? null, canonicalEditorBody, isDirty };
    if (documentId && doc && doc.id === documentId && activeSession) {
      const cleanBody = lastCleanServerBodyRef.current ?? canonicalEditorBody;
      const contentMarkdown = isDirty
        ? (draftMarkdown !== "" ? draftMarkdown : latestDraftRef.current)
        : (latestDraftRef.current !== "" ? latestDraftRef.current : (draftMarkdown || canonicalEditorBody));
      capturedSnapshotsByDocRef.current.set(documentId, {
        documentId,
        doc,
        isReadOnly,
        hasConflict,
        conflictServerDoc: conflictServerDoc ?? null,
        canonicalEditorBody,
        cleanBody,
        contentMarkdown,
        isDirty,
        session: activeSession,
      });
    }
  }, [activeSession, canonicalEditorBody, conflictServerDoc, doc, documentId, draftMarkdown, hasConflict, isDirty, isReadOnly, lastCleanServerBodyRef, latestDraftRef]);

  const lastUnloadFlushSignatureRef = useRef<string | null>(null);
  const lastScheduledDraftSignatureRef = useRef<string | null>(null);
  const lastDraftPersistAtRef = useRef(0);
  const largeThrottleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLargeDraftRef = useRef<{
    readonly documentId: DocumentId;
    readonly payload: StoredEmergencyArticleDraft;
  } | null>(null);
  const recoveredEmergencyKeyRef = useRef<string | null>(null);
  const recoveredCommittedMarkdownRef = useRef<string | null>(null);
  const evaluatedReplayMountKeyRef = useRef<string | null>(null);
  const wroteEmergencyThisMountRef = useRef(false);

  const clearLargeThrottleTimer = useCallback(() => {
    if (largeThrottleTimerRef.current !== null) {
      clearTimeout(largeThrottleTimerRef.current);
      largeThrottleTimerRef.current = null;
    }
    pendingLargeDraftRef.current = null;
  }, []);

  const draftSafetyRef = useRef<DraftSafetyController<StoredEmergencyArticleDraft> | null>(null);
  const createDraftSafetyController = useCallback(() => {
    const baseStorage = createEmergencyArticleDraftStorageAdapter(workspaceScope);
    return new DraftSafetyController<StoredEmergencyArticleDraft>({
      storage: {
        ...baseStorage,
        saveDraft(record) {
          const ok = writeStoredEmergencyArticleDraft(workspaceScope, record.payload);
          if (!ok) {
            throw new Error(`Failed to persist emergency article draft for ${record.entityId}`);
          }
          lastDraftPersistAtRef.current = Date.now();
          wroteEmergencyThisMountRef.current = true;
        },
      },
      onFlushError: () => {
        setIsDirty(true);
        setAutosaveStatus("unsaved");
      },
    });
  }, [setAutosaveStatus, setIsDirty, workspaceScope]);

  useEffect(() => {
    const controller = createDraftSafetyController();
    draftSafetyRef.current = controller;
    return () => {
      clearLargeThrottleTimer();
      controller.dispose();
      if (draftSafetyRef.current === controller) {
        draftSafetyRef.current = null;
      }
    };
  }, [clearLargeThrottleTimer, createDraftSafetyController]);

  useEffect(() => {
    if (lastActiveDocIdRef.current === documentId) return;
    lastActiveDocIdRef.current = documentId;
    lastUnloadFlushSignatureRef.current = null;
    lastScheduledDraftSignatureRef.current = null;
    lastDraftPersistAtRef.current = 0;
    recoveredEmergencyKeyRef.current = null;
    recoveredCommittedMarkdownRef.current = null;
    evaluatedReplayMountKeyRef.current = null;
    wroteEmergencyThisMountRef.current = false;
  }, [documentId]);

  useLayoutEffect(() => {
    if (!documentId) return;
    const departingDocId = documentId;
    const capturedSnapshots = capturedSnapshotsByDocRef.current;
    const activeSessions = activeSessionByDocRef.current;
    return () => {
      clearLargeThrottleTimer();
      const departedToOtherDoc = renderedDocIdRef.current !== departingDocId;
      const snapshot = capturedSnapshots.get(departingDocId);
      if (snapshot) {
        flushDepartingEmergencyDraft({
          snapshot,
          isUnmountingCurrentDoc: !departedToOtherDoc,
          workspaceScope,
          editorRef,
          latestDraftRef,
          lastCleanServerBodyRef,
          recoveredCommittedMarkdownRef,
          lastUnloadFlushSignatureRef,
          wroteEmergencyThisMountRef,
        });
      }
      if (departedToOtherDoc) {
        void draftSafetyRef.current?.markClean("document", departingDocId, undefined, { deletePersisted: false });
        capturedSnapshots.delete(departingDocId);
        activeSessions.delete(departingDocId);
      }
    };
  }, [clearLargeThrottleTimer, documentId, editorRef, lastCleanServerBodyRef, latestDraftRef, workspaceScope]);

  useDebouncedEmergencyDraftPersistence({
    options, activeSession, draftSafetyRef, lastCleanServerBodyRef, lastScheduledDraftSignatureRef,
    lastDraftPersistAtRef, largeThrottleTimerRef, pendingLargeDraftRef, recoveredCommittedMarkdownRef, clearLargeThrottleTimer,
  });

  useEmergencyDraftRecoveryEffects({
    options, activeSession, client, engine: syncCtx?.engine, queryClient, workspaceScope,
    recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, evaluatedReplayMountKeyRef, wroteEmergencyThisMountRef,
  });

  const flushArticleDraftOnUnload = useCallback((suspendReason: PlatformSuspendReason = "pagehide"): void => {
    const { doc: currentDoc, documentId: currentDocId, isReadOnly: currentReadOnly, hasConflict: currentHasConflict, conflictServerDoc: currentConflictServerDoc, canonicalEditorBody: currentCanonicalBody, isDirty: currentDirty } = unloadCtxRef.current;
    if (!currentDoc || !currentDocId || currentDoc.kind === DOCUMENT_KINDS.byKey.Outline || currentReadOnly) return;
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
    clearLargeThrottleTimer();
    latestDraftRef.current = flushedMarkdown;
    wroteEmergencyThisMountRef.current = true;
    const session = getOrCreateMountSession(activeSessionByDocRef.current, currentDocId);
    const draftPayload = buildEmergencyDraftPayload({
      documentId: currentDocId,
      baseVersion: currentDoc.version,
      cleanBody,
      contentMarkdown: flushedMarkdown,
      session,
    });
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
  }, [cancelDebouncedAutosave, clearLargeThrottleTimer, client, createDraftSafetyController, editorRef, lastCleanServerBodyRef, latestDraftRef, queryClient, setAutosaveStatus, setIsDirty, syncCtx?.engine, workspaceScope]);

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
