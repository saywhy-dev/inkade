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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDebounceCallback, useEventListener } from "usehooks-ts";
import { useUnsavedChangesBlocker } from "../shell/navigation.ts";
import type { ActiveHeadingStore } from "./types.ts";
import type { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";

export interface AutosaveFlightState {
  inFlight: boolean;
  pendingMarkdown: string | null;
  latestAckVersion: number;
}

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

  const { mutateAsync: triggerSaveDocumentAsync } = saveMutation;
  const saveMutateAsyncRef = useRef(triggerSaveDocumentAsync);
  saveMutateAsyncRef.current = triggerSaveDocumentAsync;

  const flightRef = useRef<{
    docId: DocumentId;
    state: AutosaveFlightState;
    pendingSilent: boolean;
    activePromise: Promise<boolean> | null;
    disposed: boolean;
  }>({
    docId: documentId,
    state: {
      inFlight: false,
      pendingMarkdown: null,
      latestAckVersion: doc?.id === documentId ? doc.version : 0,
    },
    pendingSilent: true,
    activePromise: null,
    disposed: false,
  });

  useEffect(() => {
    const flight = flightRef.current;
    flight.disposed = false;
    return () => {
      flight.disposed = true;
    };
  }, []);

  useEffect(() => {
    const flight = flightRef.current;
    if (flight.docId !== documentId) {
      flight.docId = documentId;
      flight.state = {
        inFlight: false,
        pendingMarkdown: null,
        latestAckVersion: doc?.id === documentId ? doc.version : 0,
      };
      flight.pendingSilent = true;
      flight.activePromise = null;
      return;
    }
    if (doc && doc.id === documentId && doc.version > flight.state.latestAckVersion) {
      flight.state.latestAckVersion = doc.version;
    }
  }, [doc, documentId]);

  const enqueueSingleFlightSave = useCallback(
    (payload: {
      readonly targetDocId: DocumentId;
      readonly markdown: string;
      readonly expectedVersion: number;
      readonly silent?: boolean;
    }): Promise<boolean> => {
      const flight = flightRef.current;
      if (flight.disposed || payload.targetDocId !== flight.docId) {
        return Promise.resolve(false);
      }
      if (payload.expectedVersion > flight.state.latestAckVersion) {
        flight.state.latestAckVersion = payload.expectedVersion;
      }
      if (flight.state.inFlight) {
        flight.state.pendingMarkdown = payload.markdown;
        if (payload.silent === false) {
          flight.pendingSilent = false;
        }
        setAutosaveStatus("saving");
        return flight.activePromise ?? Promise.resolve(true);
      }

      flight.state.inFlight = true;
      flight.state.pendingMarkdown = null;
      const runLoop = async (): Promise<boolean> => {
        let currentMarkdown = payload.markdown;
        let currentSilent = payload.silent ?? true;
        try {
          while (true) {
            if (flight.disposed || payload.targetDocId !== flight.docId) {
              return false;
            }
            setAutosaveStatus("saving");
            const updated = await saveMutateAsyncRef.current({
              targetDocId: payload.targetDocId,
              markdown: currentMarkdown,
              expectedVersion: flight.state.latestAckVersion,
              silent: currentSilent,
            });
            flight.state.latestAckVersion = Math.max(
              flight.state.latestAckVersion,
              updated.version,
            );
            if (flight.disposed || payload.targetDocId !== flight.docId) {
              return false;
            }
            if (
              flight.state.pendingMarkdown !== null &&
              flight.state.pendingMarkdown !== currentMarkdown
            ) {
              currentMarkdown = flight.state.pendingMarkdown;
              currentSilent = flight.pendingSilent;
              flight.state.pendingMarkdown = null;
              flight.pendingSilent = true;
              continue;
            }
            flight.state.pendingMarkdown = null;
            flight.pendingSilent = true;
            return true;
          }
        } catch {
          flight.state.pendingMarkdown = null;
          flight.pendingSilent = true;
          return false;
        } finally {
          if (flight.docId === payload.targetDocId) {
            flight.state.inFlight = false;
            flight.activePromise = null;
          }
        }
      };

      const promise = runLoop();
      flight.activePromise = promise;
      return promise;
    },
    [setAutosaveStatus],
  );

  const autosaveDocId = doc?.id ?? null;
  const autosaveDocVersion = doc?.version ?? null;
  const runDebouncedAutosave = useCallback(
    (payload: {
      readonly targetDocId: DocumentId;
      readonly markdown: string;
      readonly expectedVersion: number;
    }) => {
      void enqueueSingleFlightSave({ ...payload, silent: true });
    },
    [enqueueSingleFlightSave],
  );
  const debouncedAutosave = useDebounceCallback(runDebouncedAutosave, 1500);

  useEffect(() => {
    if (!editing || !isDirty || hasConflict || !autosaveDocId || autosaveDocVersion === null) {
      debouncedAutosave.cancel();
      return;
    }
    setAutosaveStatus(flightRef.current.state.inFlight ? "saving" : "unsaved");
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
      void enqueueSingleFlightSave({
        targetDocId: documentId,
        markdown,
        expectedVersion,
        silent: false,
      });
    },
    [debouncedAutosave, documentId, enqueueSingleFlightSave, latestDraftRef],
  );

  const handleSaveForLeave = useCallback(async (): Promise<boolean> => {
    if (!doc || isReadOnly) return true;
    debouncedAutosave.cancel();
    const markdown = editorRef.current?.flushMarkdown() ?? latestDraftRef.current;
    latestDraftRef.current = markdown;
    return enqueueSingleFlightSave({
      targetDocId: documentId,
      markdown,
      expectedVersion: doc.version,
      silent: true,
    });
  }, [debouncedAutosave, doc, documentId, editorRef, enqueueSingleFlightSave, isReadOnly, latestDraftRef]);

  const handleDiscardForLeave = useCallback((): void => {
    debouncedAutosave.cancel();
    flightRef.current.state.pendingMarkdown = null;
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
