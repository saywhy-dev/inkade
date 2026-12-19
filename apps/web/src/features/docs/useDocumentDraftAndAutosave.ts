import {
  computeRevisionDiff,
  stripLeadingDuplicateTitle,
  type DocumentId,
  type DocumentRecord,
  type EntityCommentRecord,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import type React from "react";
import { useInkadeClient } from "@inkade/sdk/react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useEventListener } from "usehooks-ts";
import type { ActiveHeadingStore } from "./active-heading-store.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import type {
  DocumentConflictState,
  useDocumentDetailMutations,
} from "./useDocumentDetailMutations.ts";
import { isQueuedDocumentSaveResult } from "./useDocumentSaveAndOutlineMutations.ts";
import { useDocumentEmergencyDraftLifecycle, readRestorableConflictEmergencyDraft } from "./useDocumentEmergencyDraftLifecycle.ts";
import {
  type AutosaveFlightState,
  useDocumentSingleFlightAutosave,
} from "./useDocumentSingleFlightAutosave.ts";
import { useEditorMarginaliaAnchors } from "./useEditorMarginaliaAnchors.ts";

export type { AutosaveFlightState };

interface ConflictRestoreInput {
  readonly documentId?: DocumentId | undefined;
  readonly workspaceScope: string;
  readonly canonicalEditorBody: string;
  readonly cleanServerVersion: number | null;
  readonly cleanServerMarkdown: string | null;
}

type DraftSessionResetArgs = Pick<
  UseDocumentDraftAndAutosaveOptions,
  | "mode"
  | "latestDraftRef"
  | "primaryScrollRef"
  | "tocJumpLockUntilRef"
  | "activeHeadingStore"
  | "setViewModeOverride"
  | "setEditorMode"
  | "setFindOpen"
  | "setSelectedReaderQuote"
  | "setShowAgentDiff"
  | "setConflict"
  | "setDraftMarkdown"
  | "setIsDirty"
  | "setAutosaveStatus"
> & {
  readonly restoreInput: ConflictRestoreInput;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastCleanServerMarkdownRef: React.MutableRefObject<string | null>;
};

function resetDraftSessionState(args: DraftSessionResetArgs): void {
  const {
    restoreInput, mode, latestDraftRef, primaryScrollRef, tocJumpLockUntilRef, activeHeadingStore,
    setViewModeOverride, setEditorMode, setFindOpen, setSelectedReaderQuote, setShowAgentDiff,
    setConflict, lastCleanServerBodyRef, lastCleanServerMarkdownRef, setDraftMarkdown, setIsDirty, setAutosaveStatus,
  } = args;
  const restorableConflict = restoreInput.documentId
    ? readRestorableConflictEmergencyDraft(restoreInput.workspaceScope, restoreInput.documentId)
    : null;
  setViewModeOverride(mode ?? null);
  setEditorMode("rich");
  setFindOpen(false);
  setSelectedReaderQuote(null);
  setShowAgentDiff(false);
  tocJumpLockUntilRef.current = 0;
  activeHeadingStore.set(null);
  primaryScrollRef.current?.scrollTo({ top: 0 });
  if (restorableConflict) {
    setConflict({ serverDoc: restorableConflict.serverDoc });
    lastCleanServerBodyRef.current = restoreInput.canonicalEditorBody;
    lastCleanServerMarkdownRef.current = restorableConflict.serverDoc.contentMarkdown;
    latestDraftRef.current = restorableConflict.contentMarkdown;
    setDraftMarkdown(restorableConflict.contentMarkdown);
    setIsDirty(true);
    setAutosaveStatus("unsaved");
    return;
  }
  setConflict(null);
  lastCleanServerBodyRef.current = null;
  lastCleanServerMarkdownRef.current = restoreInput.cleanServerMarkdown ?? null;
  latestDraftRef.current = "";
  setDraftMarkdown("");
  setIsDirty(false);
  setAutosaveStatus("idle");
}

export interface UseDocumentDraftAndAutosaveOptions {
  readonly documentId?: DocumentId | undefined;
  readonly editorSessionKey?: string | undefined;
  readonly mode?: "read" | "edit" | undefined;
  readonly doc: DocumentRecord | null;
  readonly editing: boolean;
  readonly isReadOnly: boolean;
  readonly draftMarkdown: string;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly isDirty: boolean;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">
  >;
  readonly conflict: DocumentConflictState | null;
  readonly syncConflict?: boolean | undefined;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setViewModeOverride: React.Dispatch<React.SetStateAction<"edit" | "read" | null>>;
  readonly setEditorMode: React.Dispatch<React.SetStateAction<"rich" | "source">>;
  readonly setFindOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setSelectedReaderQuote: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setShowAgentDiff: React.Dispatch<React.SetStateAction<boolean>>;
  readonly primaryScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly editorHostEl?: HTMLDivElement | null | undefined;
  readonly activeComments: readonly EntityCommentRecord[];
  readonly readerFont: ReaderTypographyPrefs["fontFamily"];
  readonly readerMeasure: ReaderTypographyPrefs["measure"];
  readonly tocJumpLockUntilRef: React.MutableRefObject<number>;
  readonly activeHeadingStore: ActiveHeadingStore;
  readonly saveMutation: ReturnType<typeof useDocumentDetailMutations>["saveMutation"];
  readonly onSaveAckRef?: React.MutableRefObject<((updated: DocumentRecord) => void) | null> | undefined;
  readonly autosaveDebounceMs?: number | undefined;
}

export function useDocumentDraftAndAutosave({
  documentId,
  editorSessionKey,
  mode,
  doc,
  editing,
  isReadOnly,
  draftMarkdown,
  setDraftMarkdown,
  latestDraftRef,
  isDirty,
  setIsDirty,
  setAutosaveStatus,
  conflict,
  syncConflict = false,
  setConflict,
  setViewModeOverride,
  setEditorMode,
  setFindOpen,
  setSelectedReaderQuote,
  setShowAgentDiff,
  primaryScrollRef,
  editorRef,
  editorHostRef,
  editorHostEl,
  activeComments,
  readerFont,
  readerMeasure,
  tocJumpLockUntilRef,
  activeHeadingStore,
  saveMutation,
  onSaveAckRef,
  autosaveDebounceMs = 1500,
}: UseDocumentDraftAndAutosaveOptions) {
  const editorAnchorPositions = useEditorMarginaliaAnchors({
    editing,
    editorHostRef,
    editorHostEl,
    activeComments,
    docId: doc?.id,
    draftMarkdown,
    readerFont,
    readerMeasure,
  });

  const client = useInkadeClient();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
  const effectiveSessionKey = editorSessionKey ?? documentId ?? "__draft__";
  const hasConflict = Boolean(conflict) || syncConflict;
  const conflictServerDoc = conflict?.serverDoc ?? null;

  const canonicalEditorBody = useMemo(
    () => (doc ? stripLeadingDuplicateTitle(doc.contentMarkdown, doc.title) : ""),
    [doc],
  );
  const lastCleanServerBodyRef = useRef<string | null>(
    doc?.id === documentId ? canonicalEditorBody : null,
  );
  const lastCleanServerMarkdownRef = useRef<string | null>(
    doc && doc.id === documentId ? doc.contentMarkdown : null,
  );
  const lastAckedServerVersionRef = useRef<{
    readonly docId: DocumentId;
    readonly version: number;
  } | null>(
    doc && doc.id === documentId ? { docId: doc.id, version: doc.version } : null,
  );

  const conflictRestoreInputRef = useRef<ConflictRestoreInput>({
    documentId,
    workspaceScope,
    canonicalEditorBody,
    cleanServerVersion: doc && doc.id === documentId ? doc.version : null,
    cleanServerMarkdown: doc && doc.id === documentId ? doc.contentMarkdown : null,
  });
  useLayoutEffect(() => {
    const prev = conflictRestoreInputRef.current;
    const sameDoc = prev.documentId === documentId;
    const preserveCleanBaseline =
      sameDoc &&
      doc !== null &&
      doc.id === documentId &&
      isQueuedDocumentSaveResult(saveMutation.data) &&
      prev.cleanServerVersion !== null &&
      doc.version <= prev.cleanServerVersion &&
      lastCleanServerMarkdownRef.current !== null;
    conflictRestoreInputRef.current = {
      documentId,
      workspaceScope,
      canonicalEditorBody,
      cleanServerVersion: preserveCleanBaseline
        ? prev.cleanServerVersion
        : doc && doc.id === documentId
          ? doc.version
          : null,
      cleanServerMarkdown: preserveCleanBaseline
        ? lastCleanServerMarkdownRef.current
        : doc && doc.id === documentId
          ? doc.contentMarkdown
          : null,
    };
  }, [canonicalEditorBody, doc, documentId, saveMutation.data, workspaceScope]);

  useEffect(() => {
    resetDraftSessionState({
      restoreInput: conflictRestoreInputRef.current,
      mode, latestDraftRef, primaryScrollRef, tocJumpLockUntilRef, activeHeadingStore,
      setViewModeOverride, setEditorMode, setFindOpen, setSelectedReaderQuote, setShowAgentDiff,
      setConflict, lastCleanServerBodyRef, lastCleanServerMarkdownRef, setDraftMarkdown, setIsDirty, setAutosaveStatus,
    });
  }, [
    activeHeadingStore, effectiveSessionKey, latestDraftRef, mode, primaryScrollRef,
    setAutosaveStatus, setConflict, setDraftMarkdown, setEditorMode, setFindOpen,
    setIsDirty, setSelectedReaderQuote, setShowAgentDiff, setViewModeOverride, tocJumpLockUntilRef,
  ]);

  const { handleImmediateSave, cancelDebouncedAutosave } = useDocumentSingleFlightAutosave({
    documentId, doc, editing, isReadOnly, draftMarkdown, canonicalEditorBody,
    setDraftMarkdown, latestDraftRef, lastCleanServerBodyRef, lastCleanServerMarkdownRef, lastAckedServerVersionRef, isDirty, setIsDirty,
    setAutosaveStatus, conflict, setConflict, editorRef, saveMutation, onSaveAckRef, autosaveDebounceMs,
  });

  useDocumentEmergencyDraftLifecycle({
    documentId, doc, isReadOnly, isDirty, hasConflict, conflictServerDoc, canonicalEditorBody, draftMarkdown,
    latestDraftRef, lastCleanServerBodyRef, lastAckedServerVersionRef, editorRef, setDraftMarkdown,
    setIsDirty, setConflict, setAutosaveStatus, saveMutation, cancelDebouncedAutosave,
  });

  useEventListener("beforeunload", (event: BeforeUnloadEvent) => {
    if (!isDirty) return;
    event.preventDefault();
    event.returnValue = "";
  });

  const conflictDiff = useMemo(() => {
    if (!conflictServerDoc) return null;
    return computeRevisionDiff(draftMarkdown, conflictServerDoc.contentMarkdown);
  }, [draftMarkdown, conflictServerDoc]);

  return { canonicalEditorBody, handleImmediateSave, conflictDiff, editorAnchorPositions };
}
