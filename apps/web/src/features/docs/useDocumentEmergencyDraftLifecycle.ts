import { DOCUMENT_KINDS, type DocumentId, type DocumentRecord, type DocumentAutosaveStatus } from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import type { DraftSafetyController, InkadeClient, PlatformSuspendReason } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  shouldClearDraftAfterSettlement,
  SingleFlightSaveQueue,
  useOptionalSyncEngine,
  type SingleFlightSaveResult,
} from "@inkade/client-runtime";
import type { SyncEngine } from "@inkade/sync-engine";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef } from "react";
import { getActiveWorkspaceId } from "../../lib/api.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
import {
  encodeDraftStorageScope,
  isPriorSessionEmergencyDraft,
  type StoredEmergencyArticleDraft,
} from "../shell/unload-draft/article-storage.ts";
import {
  clearWebArticleEmergencyDraft,
  clearWebArticleEmergencyDraftIfUnchanged,
  flushWebArticleDraftOnSuspend,
  getWebDraftSafetyController,
  readWebArticleEmergencyDraft,
  registerWebDraftFlushErrorListener,
  registerWebDraftPersistListener,
  WEB_DRAFT_ENTITY_TYPES,
  writeWebArticleEmergencyDraft,
  type WebEmergencyDraftPayload,
} from "../shell/web-draft-safety-store.ts";
import {
  clearConflictedEmergencyDraftMarker,
  readConflictedEmergencyDraftMarker,
  scheduleConflictResolutionUi,
  writeConflictedEmergencyDraftMarker,
} from "./emergency-draft-markers.ts";
import {
  dispatchArticleUnloadBackup,
  replayEmergencyDraftOnline,
  useEmergencyDraftOutboxAckCleanup,
  type EmergencyDraftReplayOutcome,
} from "./emergency-draft-replay.ts";
import {
  useConflictResolvedUnloadGuard,
  type DocumentConflictState,
} from "./useDocumentSaveAndOutlineMutations.ts";
import type { SavePayload } from "./document-autosave-flight.ts";
import type { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";

export interface RestorableConflictEmergencyDraft {
  readonly contentMarkdown: string;
  readonly serverDoc: DocumentRecord;
}

export function readRestorableConflictEmergencyDraft(
  workspaceScope: string,
  documentId: DocumentId,
): RestorableConflictEmergencyDraft | null {
  const emergency = readWebArticleEmergencyDraft(workspaceScope, documentId);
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
  readonly getLatestAckVersion?: ((docId: DocumentId) => number) | undefined;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<DocumentAutosaveStatus>
  >;
  readonly saveMutation: ReturnType<typeof useDocumentDetailMutations>["saveMutation"];
  readonly enqueueSingleFlightSave?:
    | ((payload: SavePayload) => Promise<SingleFlightSaveResult<DocumentRecord>>)
    | undefined;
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
  readonly getLatestAckVersion?: ((docId: DocumentId) => number) | undefined;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
  readonly workspaceScope: string;
  readonly recoveredEmergencyKeyRef: React.MutableRefObject<string | null>;
  readonly recoveredCommittedMarkdownRef: React.MutableRefObject<string | null>;
  readonly wroteEmergencyThisMountRef: React.MutableRefObject<boolean>;
}): void {
  const {
    documentId, doc, isDirty, hasConflict, canonicalEditorBody, activeSessionId,
    latestDraftRef, lastCleanServerBodyRef, getLatestAckVersion, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
    workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
  } = args;

  if (recoveredCommittedMarkdownRef.current !== null && canonicalEditorBody === recoveredCommittedMarkdownRef.current) {
    recoveredCommittedMarkdownRef.current = null;
  }
  if (doc && documentId && doc.kind !== DOCUMENT_KINDS.byKey.Outline && !wroteEmergencyThisMountRef.current) {
    const emergency = readWebArticleEmergencyDraft(workspaceScope, doc.id);
    if (emergency && activeSessionId !== null && !isPriorSessionEmergencyDraft(emergency, activeSessionId)) {
      return;
    }
    const conflictMarker = readConflictedEmergencyDraftMarker(workspaceScope, doc.id);
    if (emergency && emergency.contentMarkdown === canonicalEditorBody) {
      clearWebArticleEmergencyDraft(workspaceScope, doc.id);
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
  const latestAckVersion = getLatestAckVersion?.(doc.id) ?? 0;
  if (latestAckVersion > 0 && doc.version < latestAckVersion) return;
  const divergedBeforeDirtyFlag =
    lastCleanServerBodyRef.current !== null &&
    latestDraftRef.current !== lastCleanServerBodyRef.current &&
    latestDraftRef.current !== canonicalEditorBody;
  if (divergedBeforeDirtyFlag) return;
  lastCleanServerBodyRef.current = canonicalEditorBody;
  latestDraftRef.current = canonicalEditorBody;
  setDraftMarkdown(canonicalEditorBody);
}

function settleEmergencyDraftRecovery(args: {
  readonly outcome: EmergencyDraftReplayOutcome["outcome"];
  readonly result?: SingleFlightSaveResult<DocumentRecord> | undefined;
  readonly syncedBody: string;
  readonly workspaceScope: string;
  readonly documentId: DocumentId;
  readonly emergency: StoredEmergencyArticleDraft;
  readonly wroteEmergencyThisMountRef: React.MutableRefObject<boolean>;
  readonly activeDocIdRef: React.MutableRefObject<DocumentId | undefined>;
  readonly hasConflictRef: React.MutableRefObject<boolean>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly markSynced: (body: string) => void;
  readonly resetRecovery: () => void;
}): void {
  const {
    outcome, result, syncedBody, workspaceScope, documentId, emergency,
    wroteEmergencyThisMountRef, activeDocIdRef, hasConflictRef, latestDraftRef,
    markSynced, resetRecovery,
  } = args;
  const succeeded = outcome === "already_synced" || outcome === "saved";
  const cancelledOrSuperseded =
    result?.status === "cancelled" || result?.status === "superseded";
  const shouldClear = shouldClearDraftAfterSettlement({
    succeeded,
    queued: outcome === "queued",
    superseded: wroteEmergencyThisMountRef.current || activeDocIdRef.current !== documentId,
    cancelled: cancelledOrSuperseded,
    hasConflict: hasConflictRef.current,
    savedContent: emergency.contentMarkdown,
    latestContent: latestDraftRef.current,
  });
  if (!shouldClear) {
    resetRecovery();
    return;
  }
  const cleared = clearWebArticleEmergencyDraftIfUnchanged(workspaceScope, documentId, emergency);
  if (cleared) {
    clearConflictedEmergencyDraftMarker(workspaceScope, documentId);
  }
  markSynced(syncedBody);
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
  readonly getLatestAckVersion?: ((docId: DocumentId) => number) | undefined;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
  readonly workspaceScope: string;
  readonly recoveredEmergencyKeyRef: React.MutableRefObject<string | null>;
  readonly recoveredCommittedMarkdownRef: React.MutableRefObject<string | null>;
  readonly evaluatedReplayMountKeyRef: React.MutableRefObject<string | null>;
  readonly wroteEmergencyThisMountRef: React.MutableRefObject<boolean>;
  readonly activeDocIdRef: React.MutableRefObject<DocumentId | undefined>;
  readonly hasConflictRef: React.MutableRefObject<boolean>;
  readonly engine: SyncEngine | null | undefined;
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly enqueueSave: (payload: SavePayload) => Promise<SingleFlightSaveResult<DocumentRecord>>;
}): void {
  const {
    documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody, activeSession,
    latestDraftRef, lastCleanServerBodyRef, editorRef,
    setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
    workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, evaluatedReplayMountKeyRef,
    wroteEmergencyThisMountRef, activeDocIdRef, hasConflictRef,
    engine, client, queryClient, enqueueSave,
  } = args;

  if (!doc || doc.kind === DOCUMENT_KINDS.byKey.Outline || !documentId || isReadOnly || !activeSession || wroteEmergencyThisMountRef.current) return;
  const mountReplayKey = `${documentId}:${activeSession.mountEpoch}`;
  if (evaluatedReplayMountKeyRef.current === mountReplayKey) return;

  const emergency = readWebArticleEmergencyDraft(workspaceScope, documentId);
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
    clearWebArticleEmergencyDraft(workspaceScope, documentId);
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
  const settle = (
    outcome: Exclude<EmergencyDraftReplayOutcome["outcome"], "conflict">,
    syncedBody: string,
    result?: SingleFlightSaveResult<DocumentRecord>,
  ) =>
    settleEmergencyDraftRecovery({
      outcome, result, syncedBody, workspaceScope, documentId, emergency,
      wroteEmergencyThisMountRef, activeDocIdRef, hasConflictRef, latestDraftRef,
      markSynced, resetRecovery,
    });

  if (isSyncOfflineNow(engine)) {
    if (!engine) return;
    evaluatedReplayMountKeyRef.current = mountReplayKey;
    recoveredEmergencyKeyRef.current = recoveryKey;
    recoveredCommittedMarkdownRef.current = emergency.contentMarkdown;
    void enqueueSave({
      targetDocId: documentId,
      markdown: emergency.contentMarkdown,
      expectedVersion: doc.version,
      silent: true,
    })
      .then(async (result) => {
        if (!result.ok) {
          settle("failed", emergency.contentMarkdown, result);
          return;
        }
        await engine.flushLocalDraftsNow();
        settle("saved", emergency.contentMarkdown, result);
      })
      .catch(resetRecovery);
    return;
  }

  evaluatedReplayMountKeyRef.current = mountReplayKey;
  recoveredEmergencyKeyRef.current = recoveryKey;
  recoveredCommittedMarkdownRef.current = emergency.contentMarkdown;
  void replayEmergencyDraftOnline({ client, queryClient, documentId, doc, emergency, enqueueSave })
    .then((replayResult) => {
      // Only discard the recoverable local copy after an acknowledged save and when no newer
      // draft or conflict superseded it; failed, queued, or drifted recoveries keep local state.
      if (replayResult.outcome === "already_synced") {
        settle("already_synced", replayResult.serverBody);
        return;
      }
      if (replayResult.outcome === "conflict") {
        const latestBody = replayResult.latestDoc.contentMarkdown;
        lastCleanServerBodyRef.current = canonicalEditorBody;
        latestDraftRef.current = emergency.contentMarkdown;
        setDraftMarkdown(emergency.contentMarkdown);
        setIsDirty(true);
        setAutosaveStatus("unsaved");
        writeConflictedEmergencyDraftMarker(workspaceScope, {
          documentId,
          baseVersion: emergency.baseVersion,
          serverDoc: replayResult.latestDoc,
          updatedAt: new Date().toISOString(),
        });
        if (latestBody !== emergency.contentMarkdown) {
          scheduleConflictResolutionUi(setConflict, replayResult.latestDoc);
        }
        return;
      }
      settle(replayResult.outcome, emergency.contentMarkdown, replayResult.result);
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
  readonly activeDocIdRef: React.MutableRefObject<DocumentId | undefined>;
  readonly hasConflictRef: React.MutableRefObject<boolean>;
  readonly enqueueSave: (payload: SavePayload) => Promise<SingleFlightSaveResult<DocumentRecord>>;
}): void {
  const {
    options, activeSession, client, engine, queryClient, workspaceScope,
    recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, evaluatedReplayMountKeyRef,
    wroteEmergencyThisMountRef, activeDocIdRef, hasConflictRef, enqueueSave,
  } = args;
  const {
    documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody,
    latestDraftRef, lastCleanServerBodyRef, getLatestAckVersion, editorRef, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
  } = options;

  useEffect(() => {
    applyEmergencyDraftSnapshot({
      documentId, doc, isDirty, hasConflict, canonicalEditorBody,
      activeSessionId: activeSession?.sessionId ?? null,
      latestDraftRef, lastCleanServerBodyRef, getLatestAckVersion, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
      workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, wroteEmergencyThisMountRef,
    });
  }, [activeSession?.sessionId, canonicalEditorBody, doc, documentId, getLatestAckVersion, hasConflict, isDirty, lastCleanServerBodyRef, latestDraftRef, recoveredCommittedMarkdownRef, recoveredEmergencyKeyRef, setAutosaveStatus, setConflict, setDraftMarkdown, setIsDirty, workspaceScope, wroteEmergencyThisMountRef]);

  useEffect(() => {
    replayPersistedEmergencyDraft({
      documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody, activeSession,
      latestDraftRef, lastCleanServerBodyRef, editorRef,
      setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus,
      workspaceScope, recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, evaluatedReplayMountKeyRef,
      wroteEmergencyThisMountRef, activeDocIdRef, hasConflictRef,
      engine, client, queryClient, enqueueSave,
    });
  }, [activeDocIdRef, activeSession, canonicalEditorBody, client, doc, documentId, editorRef, engine, enqueueSave, evaluatedReplayMountKeyRef, hasConflict, hasConflictRef, isDirty, isReadOnly, lastCleanServerBodyRef, latestDraftRef, queryClient, recoveredCommittedMarkdownRef, recoveredEmergencyKeyRef, setAutosaveStatus, setConflict, setDraftMarkdown, setIsDirty, workspaceScope, wroteEmergencyThisMountRef]);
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
  readonly suppressAfterConflictResolveRef: React.MutableRefObject<boolean>;
}): void {
  const {
    snapshot, isUnmountingCurrentDoc, workspaceScope, editorRef, latestDraftRef,
    lastCleanServerBodyRef, recoveredCommittedMarkdownRef, lastUnloadFlushSignatureRef, wroteEmergencyThisMountRef,
    suppressAfterConflictResolveRef,
  } = args;
  if (suppressAfterConflictResolveRef.current) return;
  if (snapshot.doc.kind === DOCUMENT_KINDS.byKey.Outline || snapshot.isReadOnly) return;

  const cleanBody = isUnmountingCurrentDoc
    ? (lastCleanServerBodyRef.current ?? snapshot.cleanBody)
    : snapshot.cleanBody;
  const hasPendingEditorChanges = isUnmountingCurrentDoc && (editorRef.current?.hasPendingChanges() ?? false);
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

  const persistedOk = writeWebArticleEmergencyDraft(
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
  readonly controller: DraftSafetyController<WebEmergencyDraftPayload>;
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
    options, activeSession, controller, lastCleanServerBodyRef, lastScheduledDraftSignatureRef,
    lastDraftPersistAtRef, largeThrottleTimerRef, pendingLargeDraftRef, recoveredCommittedMarkdownRef, clearLargeThrottleTimer,
  } = args;
  const { documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody, draftMarkdown } = options;

  useEffect(() => {
    if (!documentId) return;
    if (!isDirty && !hasConflict) {
      clearLargeThrottleTimer();
      lastScheduledDraftSignatureRef.current = null;
      void controller
        .markClean(WEB_DRAFT_ENTITY_TYPES.article, documentId, undefined, { deletePersisted: false })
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
        .markClean(WEB_DRAFT_ENTITY_TYPES.article, documentId, undefined, { deletePersisted: false })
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
        void controller.markClean(WEB_DRAFT_ENTITY_TYPES.article, documentId, undefined, { deletePersisted: false });
        pendingLargeDraftRef.current = { documentId, payload };
        if (largeThrottleTimerRef.current === null) {
          const delay = Math.max(400, LARGE_DRAFT_THROTTLE_MS - elapsed);
          largeThrottleTimerRef.current = setTimeout(() => {
            largeThrottleTimerRef.current = null;
            const pending = pendingLargeDraftRef.current;
            pendingLargeDraftRef.current = null;
            if (!pending) return;
            controller.markDirty({
              entityType: WEB_DRAFT_ENTITY_TYPES.article,
              entityId: pending.documentId,
              payload: { kind: "article", draft: pending.payload },
              immediate: true,
            });
          }, delay);
        }
        return;
      }
    }

    clearLargeThrottleTimer();
    controller.markDirty({
      entityType: WEB_DRAFT_ENTITY_TYPES.article,
      entityId: documentId,
      payload: { kind: "article", draft: payload },
    });
  }, [activeSession, canonicalEditorBody, clearLargeThrottleTimer, controller, doc, documentId, draftMarkdown, hasConflict, isDirty, isReadOnly, largeThrottleTimerRef, lastCleanServerBodyRef, lastDraftPersistAtRef, lastScheduledDraftSignatureRef, pendingLargeDraftRef, recoveredCommittedMarkdownRef]);
}

function useEmergencyRecoverySaveQueue(args: {
  readonly documentId: DocumentId | undefined;
  readonly hasConflict: boolean;
  readonly saveMutateAsync: UseDocumentEmergencyDraftLifecycleOptions["saveMutation"]["mutateAsync"];
  readonly externalEnqueueSave: UseDocumentEmergencyDraftLifecycleOptions["enqueueSingleFlightSave"];
}) {
  const { documentId, hasConflict, saveMutateAsync, externalEnqueueSave } = args;
  const activeDocIdRef = useRef<DocumentId | undefined>(documentId);
  const hasConflictRef = useRef(hasConflict);
  const saveMutateAsyncRef = useRef(saveMutateAsync);
  const fallbackQueueRef = useRef<SingleFlightSaveQueue<SavePayload, DocumentRecord, DocumentId> | null>(null);

  const ensureFallbackQueue = useCallback(() => {
    if (fallbackQueueRef.current === null) {
      fallbackQueueRef.current = new SingleFlightSaveQueue<SavePayload, DocumentRecord, DocumentId>({
        initialKey: activeDocIdRef.current ?? null,
        isEquivalent: (current, pending) => current.markdown === pending.markdown,
        execute: (payload) => saveMutateAsyncRef.current(payload),
      });
    }
    return fallbackQueueRef.current;
  }, []);

  const enqueueSave = useCallback(
    (payload: SavePayload): Promise<SingleFlightSaveResult<DocumentRecord>> =>
      externalEnqueueSave ? externalEnqueueSave(payload) : ensureFallbackQueue().enqueue(payload),
    [ensureFallbackQueue, externalEnqueueSave],
  );

  useLayoutEffect(() => {
    activeDocIdRef.current = documentId;
    hasConflictRef.current = hasConflict;
    saveMutateAsyncRef.current = saveMutateAsync;
  }, [documentId, hasConflict, saveMutateAsync]);

  useEffect(() => {
    const queue = ensureFallbackQueue();
    queue.activate();
    return () => {
      queue.dispose();
    };
  }, [ensureFallbackQueue]);

  return { activeDocIdRef, hasConflictRef, fallbackQueueRef, enqueueSave };
}

function useArticleUnloadListeners(
  flushArticleDraftOnUnload: (source: "pagehide" | "visibilitychange") => void,
  lastUnloadFlushSignatureRef: React.MutableRefObject<string | null>,
): void {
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
  }, [flushArticleDraftOnUnload, lastUnloadFlushSignatureRef]);
}

export function useDocumentEmergencyDraftLifecycle(
  options: UseDocumentEmergencyDraftLifecycleOptions,
): void {
  const {
    documentId, doc, isReadOnly, isDirty, hasConflict, conflictServerDoc, canonicalEditorBody, draftMarkdown,
    latestDraftRef, lastCleanServerBodyRef, editorRef, setDraftMarkdown, setConflict, setIsDirty, setAutosaveStatus, cancelDebouncedAutosave,
  } = options;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const workspaceScope = encodeDraftStorageScope(
    resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl),
    getActiveWorkspaceId(),
  );

  const renderedDocIdRef = useRef<DocumentId | undefined>(documentId);
  const { activeDocIdRef, hasConflictRef, fallbackQueueRef, enqueueSave } = useEmergencyRecoverySaveQueue({
    documentId,
    hasConflict,
    saveMutateAsync: options.saveMutation.mutateAsync,
    externalEnqueueSave: options.enqueueSingleFlightSave,
  });
  useInsertionEffect(() => {
    renderedDocIdRef.current = documentId;
  }, [documentId]);
  const activeSessionByDocRef = useRef(new Map<DocumentId, EmergencyDraftMountSession>());
  const activeSession = documentId ? getOrCreateMountSession(activeSessionByDocRef.current, documentId) : null;
  const capturedSnapshotsByDocRef = useRef(new Map<DocumentId, CapturedDocSnapshot>());
  const lastActiveDocIdRef = useRef<DocumentId | undefined>(documentId);

  const currentDocRef = useRef<DocumentRecord | null>(doc);
  const unloadCtxRef = useRef<UnloadSnapshotContext>({
    doc, documentId, isReadOnly, hasConflict, conflictServerDoc: conflictServerDoc ?? null, canonicalEditorBody, isDirty,
  });
  useLayoutEffect(() => {
    currentDocRef.current = doc;
    unloadCtxRef.current = { doc, documentId, isReadOnly, hasConflict, conflictServerDoc: conflictServerDoc ?? null, canonicalEditorBody, isDirty };
    if (documentId && doc && doc.id === documentId && activeSession) {
      const cleanBody = lastCleanServerBodyRef.current ?? canonicalEditorBody;
      const contentMarkdown = isDirty
        ? (draftMarkdown !== "" ? draftMarkdown : latestDraftRef.current)
        : (latestDraftRef.current !== "" ? latestDraftRef.current : (draftMarkdown || canonicalEditorBody));
      capturedSnapshotsByDocRef.current.set(documentId, {
        documentId, doc, isReadOnly, hasConflict, conflictServerDoc: conflictServerDoc ?? null,
        canonicalEditorBody, cleanBody, contentMarkdown, isDirty, session: activeSession,
      });
    }
  }, [activeSession, canonicalEditorBody, conflictServerDoc, doc, documentId, draftMarkdown, hasConflict, isDirty, isReadOnly, lastCleanServerBodyRef, latestDraftRef]);

  const lastUnloadFlushSignatureRef = useRef<string | null>(null);
  const lastScheduledDraftSignatureRef = useRef<string | null>(null);
  const lastDraftPersistAtRef = useRef(0);
  const largeThrottleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLargeDraftRef = useRef<{ readonly documentId: DocumentId; readonly payload: StoredEmergencyArticleDraft } | null>(null);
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

  const draftSafetyController = getWebDraftSafetyController(workspaceScope);

  useEffect(() => {
    const unsubscribePersist = registerWebDraftPersistListener(workspaceScope, (event) => {
      if (
        event.entityType === WEB_DRAFT_ENTITY_TYPES.article &&
        event.entityId === renderedDocIdRef.current
      ) {
        lastDraftPersistAtRef.current = Date.now();
        wroteEmergencyThisMountRef.current = true;
      }
    });
    const unsubscribeFlushError = registerWebDraftFlushErrorListener(workspaceScope, (event) => {
      if (
        event.entityType === WEB_DRAFT_ENTITY_TYPES.article &&
        event.entityId === renderedDocIdRef.current
      ) {
        setIsDirty(true);
        setAutosaveStatus("unsaved");
      }
    });
    return () => {
      clearLargeThrottleTimer();
      unsubscribePersist();
      unsubscribeFlushError();
    };
  }, [clearLargeThrottleTimer, setAutosaveStatus, setIsDirty, workspaceScope]);

  useEffect(() => {
    if (lastActiveDocIdRef.current === documentId) return;
    lastActiveDocIdRef.current = documentId;
    fallbackQueueRef.current?.reset(documentId ?? null);
    lastUnloadFlushSignatureRef.current = null;
    lastScheduledDraftSignatureRef.current = null;
    lastDraftPersistAtRef.current = 0;
    recoveredEmergencyKeyRef.current = null;
    recoveredCommittedMarkdownRef.current = null;
    evaluatedReplayMountKeyRef.current = null;
    wroteEmergencyThisMountRef.current = false;
  }, [documentId, fallbackQueueRef]);

  const clearDraftSafetyKeys = useCallback(
    (targetId: DocumentId) => {
      clearWebArticleEmergencyDraft(workspaceScope, targetId);
      clearConflictedEmergencyDraftMarker(workspaceScope, targetId);
      void draftSafetyController.markClean(WEB_DRAFT_ENTITY_TYPES.article, targetId, undefined, { deletePersisted: true });
      void draftSafetyController.markClean(WEB_DRAFT_ENTITY_TYPES.outline, targetId, undefined, { deletePersisted: true });
    },
    [draftSafetyController, workspaceScope],
  );
  const suppressAfterConflictResolveRef = useConflictResolvedUnloadGuard({
    documentId, draftMarkdown, isDirty, workspaceScope, currentDocRef, latestDraftRef,
    lastCleanServerBodyRef, lastScheduledDraftSignatureRef, lastUnloadFlushSignatureRef,
    recoveredCommittedMarkdownRef, cancelDebouncedAutosave, clearLargeThrottleTimer,
    clearDraftSafetyKeys, setDraftMarkdown, setConflict, setIsDirty, setAutosaveStatus,
  });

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
          suppressAfterConflictResolveRef,
        });
      }
      if (departedToOtherDoc) {
        void draftSafetyController.markClean(WEB_DRAFT_ENTITY_TYPES.article, departingDocId, undefined, { deletePersisted: false });
        capturedSnapshots.delete(departingDocId);
        activeSessions.delete(departingDocId);
      }
    };
  }, [clearLargeThrottleTimer, documentId, draftSafetyController, editorRef, lastCleanServerBodyRef, latestDraftRef, suppressAfterConflictResolveRef, workspaceScope]);

  useDebouncedEmergencyDraftPersistence({
    options, activeSession, controller: draftSafetyController, lastCleanServerBodyRef, lastScheduledDraftSignatureRef,
    lastDraftPersistAtRef, largeThrottleTimerRef, pendingLargeDraftRef, recoveredCommittedMarkdownRef, clearLargeThrottleTimer,
  });

  useEmergencyDraftOutboxAckCleanup({
    documentId,
    workspaceScope,
    engine: syncCtx?.engine,
    replicaStore: syncCtx?.replicaStore,
    outboxStore: syncCtx?.outboxStore,
  });

  useEmergencyDraftRecoveryEffects({
    options, activeSession, client, engine: syncCtx?.engine, queryClient, workspaceScope,
    recoveredEmergencyKeyRef, recoveredCommittedMarkdownRef, evaluatedReplayMountKeyRef,
    wroteEmergencyThisMountRef, activeDocIdRef, hasConflictRef, enqueueSave,
  });

  const flushArticleDraftOnUnload = useCallback((suspendReason: PlatformSuspendReason = "pagehide"): void => {
    if (suppressAfterConflictResolveRef.current) return;
    const { doc: currentDoc, documentId: currentDocId, isReadOnly: currentReadOnly, hasConflict: currentHasConflict, conflictServerDoc: currentConflictServerDoc, canonicalEditorBody: currentCanonicalBody, isDirty: currentDirty } = unloadCtxRef.current;
    if (!currentDoc || !currentDocId || currentDoc.kind === DOCUMENT_KINDS.byKey.Outline || currentReadOnly) return;
    const cleanBody = lastCleanServerBodyRef.current ?? currentCanonicalBody;
    const hasPendingEditorChanges = editorRef.current?.hasPendingChanges() ?? false;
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
    const { promise: suspendPromise, failedSync: entryFailed } = flushWebArticleDraftOnSuspend(
      workspaceScope,
      draftPayload,
      suspendReason,
    );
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
  }, [cancelDebouncedAutosave, clearLargeThrottleTimer, client, editorRef, lastCleanServerBodyRef, latestDraftRef, queryClient, setAutosaveStatus, setIsDirty, suppressAfterConflictResolveRef, syncCtx?.engine, workspaceScope]);

  useArticleUnloadListeners(flushArticleDraftOnUnload, lastUnloadFlushSignatureRef);
}
