import {
  computeRevisionDiff,
  stripLeadingDuplicateTitle,
  type DocumentHighlight,
  type DocumentId,
  type DocumentRecord,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import type React from "react";
import { useEffect, useMemo, useRef } from "react";
import { useEventListener } from "usehooks-ts";
import type { ActiveHeadingStore } from "./active-heading-store.ts";
import type {
  DocumentConflictState,
  useDocumentDetailMutations,
} from "./useDocumentDetailMutations.ts";
import { useDocumentEmergencyDraftLifecycle } from "./useDocumentEmergencyDraftLifecycle.ts";
import {
  type AutosaveFlightState,
  useDocumentSingleFlightAutosave,
} from "./useDocumentSingleFlightAutosave.ts";
import { useEditorMarginaliaAnchors } from "./useEditorMarginaliaAnchors.ts";

export type { AutosaveFlightState };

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
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setViewModeOverride: React.Dispatch<React.SetStateAction<"edit" | "read" | null>>;
  readonly setEditorMode: React.Dispatch<React.SetStateAction<"rich" | "source">>;
  readonly setFindOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setSelectedReaderQuote: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setShowAgentDiff: React.Dispatch<React.SetStateAction<boolean>>;
  readonly primaryScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly activeHighlights: readonly DocumentHighlight[];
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
  setConflict,
  setViewModeOverride,
  setEditorMode,
  setFindOpen,
  setSelectedReaderQuote,
  setShowAgentDiff,
  primaryScrollRef,
  editorRef,
  editorHostRef,
  activeHighlights,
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
    activeHighlights,
    docId: doc?.id,
    draftMarkdown,
    readerFont,
    readerMeasure,
  });

  const effectiveSessionKey = editorSessionKey ?? documentId ?? "__draft__";
  const hasConflict = Boolean(conflict);
  const conflictServerDoc = conflict?.serverDoc ?? null;

  const canonicalEditorBody = useMemo(
    () => (doc ? stripLeadingDuplicateTitle(doc.contentMarkdown, doc.title) : ""),
    [doc],
  );
  const lastCleanServerBodyRef = useRef<string | null>(
    doc?.id === documentId ? canonicalEditorBody : null,
  );

  useEffect(() => {
    setViewModeOverride(mode ?? null);
    setEditorMode("rich");
    setFindOpen(false);
    setSelectedReaderQuote(null);
    setShowAgentDiff(false);
    setConflict(null);
    lastCleanServerBodyRef.current = null;
    latestDraftRef.current = "";
    setDraftMarkdown("");
    setIsDirty(false);
    setAutosaveStatus("idle");
    tocJumpLockUntilRef.current = 0;
    activeHeadingStore.set(null);
    primaryScrollRef.current?.scrollTo({ top: 0 });
  }, [
    activeHeadingStore, effectiveSessionKey, latestDraftRef, mode, primaryScrollRef,
    setAutosaveStatus, setConflict, setDraftMarkdown, setEditorMode, setFindOpen,
    setIsDirty, setSelectedReaderQuote, setShowAgentDiff, setViewModeOverride, tocJumpLockUntilRef,
  ]);

  const { handleImmediateSave, cancelDebouncedAutosave } = useDocumentSingleFlightAutosave({
    documentId, doc, editing, isReadOnly, draftMarkdown, canonicalEditorBody,
    setDraftMarkdown, latestDraftRef, lastCleanServerBodyRef, isDirty, setIsDirty,
    setAutosaveStatus, conflict, setConflict, editorRef, saveMutation, onSaveAckRef, autosaveDebounceMs,
  });

  useDocumentEmergencyDraftLifecycle({
    documentId, doc, isReadOnly, isDirty, hasConflict, canonicalEditorBody,
    latestDraftRef, lastCleanServerBodyRef, editorRef, setDraftMarkdown,
    setIsDirty, setAutosaveStatus, saveMutation, cancelDebouncedAutosave,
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
