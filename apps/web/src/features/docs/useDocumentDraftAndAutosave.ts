import {
  computeRevisionDiff,
  stripLeadingDuplicateTitle,
  type DocumentHighlight,
  type DocumentId,
  type DocumentRecord,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { ArticleEditorHandle, MarginaliaAnchorPosition } from "@inkade/editor";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useDebounceCallback, useEventListener } from "usehooks-ts";
import { useUnsavedChangesBlocker } from "../shell/navigation.ts";
import type { ActiveHeadingStore } from "./types.ts";
import type { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";

export interface UseDocumentDraftAndAutosaveOptions {
  readonly documentId: DocumentId;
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
  readonly hasConflict: boolean;
  readonly setHasConflict: React.Dispatch<React.SetStateAction<boolean>>;
  readonly conflictServerDoc: DocumentRecord | null;
  readonly setConflictServerDoc: React.Dispatch<React.SetStateAction<DocumentRecord | null>>;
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
}

export function useDocumentDraftAndAutosave({
  documentId,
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
  hasConflict,
  setHasConflict,
  conflictServerDoc,
  setConflictServerDoc,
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
}: UseDocumentDraftAndAutosaveOptions) {
  const { t } = useInkadeTranslation();
  const [editorAnchorPositions, setEditorAnchorPositions] = useState<MarginaliaAnchorPosition[]>(
    [],
  );

  useEffect(() => {
    if (!editing) {
      setEditorAnchorPositions([]);
      return;
    }
    const host = editorHostRef.current;
    if (!host) return;

    let rafId = 0;
    const measure = (): void => {
      const container = editorHostRef.current;
      if (!container) return;
      const hostRect = container.getBoundingClientRect();
      const marks = container.querySelectorAll<HTMLElement>("mark[data-highlight-id]");
      const seen = new Set<string>();
      const next: MarginaliaAnchorPosition[] = [];
      for (const mark of marks) {
        const hlId = mark.getAttribute("data-highlight-id");
        if (!hlId || seen.has(hlId)) continue;
        seen.add(hlId);
        const rect = mark.getBoundingClientRect();
        next.push({
          kind: "highlight",
          id: hlId,
          top: Math.max(0, Math.round(rect.top - hostRect.top)),
        });
      }
      setEditorAnchorPositions((prev) => {
        if (
          prev.length === next.length &&
          prev.every(
            (p, idx) =>
              p.id === next[idx]?.id && Math.abs(p.top - (next[idx]?.top ?? 0)) <= 1,
          )
        ) {
          return prev;
        }
        return next;
      });
    };

    const scheduleMeasure = (): void => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    };

    scheduleMeasure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleMeasure) : null;
    ro?.observe(host);
    const mo =
      typeof MutationObserver !== "undefined" ? new MutationObserver(scheduleMeasure) : null;
    mo?.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-highlight-id"],
    });

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [activeHighlights, doc?.id, draftMarkdown, editing, editorHostRef, readerFont, readerMeasure]);

  useEffect(() => {
    setViewModeOverride(mode ?? null);
    setEditorMode("rich");
    setFindOpen(false);
    setSelectedReaderQuote(null);
    setShowAgentDiff(false);
    setHasConflict(false);
    setConflictServerDoc(null);
    latestDraftRef.current = "";
    setDraftMarkdown("");
    setIsDirty(false);
    setAutosaveStatus("idle");
    tocJumpLockUntilRef.current = 0;
    activeHeadingStore.set(null);
    primaryScrollRef.current?.scrollTo({ top: 0 });
  }, [
    activeHeadingStore,
    documentId,
    latestDraftRef,
    mode,
    primaryScrollRef,
    setAutosaveStatus,
    setConflictServerDoc,
    setDraftMarkdown,
    setEditorMode,
    setFindOpen,
    setHasConflict,
    setIsDirty,
    setSelectedReaderQuote,
    setShowAgentDiff,
    setViewModeOverride,
    tocJumpLockUntilRef,
  ]);

  const canonicalEditorBody = useMemo(
    () => (doc ? stripLeadingDuplicateTitle(doc.contentMarkdown, doc.title) : ""),
    [doc],
  );

  useEffect(() => {
    if (doc && !isDirty && !hasConflict) {
      latestDraftRef.current = canonicalEditorBody;
      setDraftMarkdown(canonicalEditorBody);
    }
  }, [canonicalEditorBody, doc, hasConflict, isDirty, latestDraftRef, setDraftMarkdown]);

  useEventListener("beforeunload", (event: BeforeUnloadEvent) => {
    if (!isDirty) return;
    event.preventDefault();
    event.returnValue = "";
  });

  const { mutate: triggerSaveDocument } = saveMutation;
  const autosaveDocId = doc?.id ?? null;
  const autosaveDocVersion = doc?.version ?? null;
  const runDebouncedAutosave = useCallback(
    (payload: {
      readonly targetDocId: DocumentId;
      readonly markdown: string;
      readonly expectedVersion: number;
    }) => {
      setAutosaveStatus("saving");
      triggerSaveDocument({ ...payload, silent: true });
    },
    [setAutosaveStatus, triggerSaveDocument],
  );
  const debouncedAutosave = useDebounceCallback(runDebouncedAutosave, 1500);

  useEffect(() => {
    if (!editing || !isDirty || hasConflict || !autosaveDocId || autosaveDocVersion === null) {
      debouncedAutosave.cancel();
      return;
    }
    setAutosaveStatus("unsaved");
    debouncedAutosave({
      targetDocId: autosaveDocId,
      markdown: draftMarkdown,
      expectedVersion: autosaveDocVersion,
    });
  }, [
    autosaveDocId,
    autosaveDocVersion,
    debouncedAutosave,
    draftMarkdown,
    editing,
    hasConflict,
    isDirty,
    setAutosaveStatus,
  ]);

  useEffect(() => {
    debouncedAutosave.cancel();
    return () => {
      debouncedAutosave.cancel();
    };
  }, [debouncedAutosave, documentId]);

  const handleImmediateSave = useCallback(
    (markdown: string, expectedVersion: number) => {
      debouncedAutosave.cancel();
      latestDraftRef.current = markdown;
      setAutosaveStatus("saving");
      saveMutation.mutate({ targetDocId: documentId, markdown, expectedVersion });
    },
    [debouncedAutosave, documentId, latestDraftRef, saveMutation, setAutosaveStatus],
  );

  const handleSaveForLeave = useCallback(async (): Promise<boolean> => {
    if (!doc || isReadOnly) return true;
    debouncedAutosave.cancel();
    const markdown = editorRef.current?.flushMarkdown() ?? latestDraftRef.current;
    latestDraftRef.current = markdown;
    setAutosaveStatus("saving");
    try {
      await saveMutation.mutateAsync({
        targetDocId: documentId,
        markdown,
        expectedVersion: doc.version,
        silent: true,
      });
      return true;
    } catch {
      return false;
    }
  }, [debouncedAutosave, doc, documentId, editorRef, isReadOnly, latestDraftRef, saveMutation, setAutosaveStatus]);

  const handleDiscardForLeave = useCallback((): void => {
    debouncedAutosave.cancel();
    latestDraftRef.current = canonicalEditorBody;
    setDraftMarkdown(canonicalEditorBody);
    setIsDirty(false);
    setAutosaveStatus("idle");
  }, [canonicalEditorBody, debouncedAutosave, latestDraftRef, setAutosaveStatus, setDraftMarkdown, setIsDirty]);

  const navBlockerOptions = useMemo(
    () => ({
      onSaveAndLeave: handleSaveForLeave,
      onDiscardAndLeave: handleDiscardForLeave,
    }),
    [handleDiscardForLeave, handleSaveForLeave],
  );

  useUnsavedChangesBlocker(
    isDirty && !isReadOnly,
    t("document.unsavedConfirmMessage"),
    navBlockerOptions,
  );

  const conflictDiff = useMemo(() => {
    if (!conflictServerDoc) return null;
    return computeRevisionDiff(draftMarkdown, conflictServerDoc.contentMarkdown);
  }, [draftMarkdown, conflictServerDoc]);

  return {
    canonicalEditorBody,
    handleImmediateSave,
    conflictDiff,
    editorAnchorPositions,
  };
}
