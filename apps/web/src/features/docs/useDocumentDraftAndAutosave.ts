import {
  computeRevisionDiff,
  sha256Hex,
  stripLeadingDuplicateTitle,
  type DocumentHighlight,
  type DocumentId,
  type DocumentRecord,
  type ReaderTypographyPrefs,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { ArticleEditorHandle, MarginaliaAnchorPosition } from "@inkade/editor";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useInkadeClient,
  useOptionalSyncEngine,
  useRegisterActiveEditorRebase,
} from "@inkade/sdk/react";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDebounceCallback, useEventListener } from "usehooks-ts";
import { dispatchKeepaliveDocumentUpdate } from "../../lib/api.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { useUnsavedChangesBlocker } from "../shell/navigation.ts";
import {
  clearStoredEmergencyArticleDraft,
  readStoredEmergencyArticleDraft,
  writeStoredEmergencyArticleDraft,
} from "../shell/unload-draft-persistence.ts";
import type { ActiveHeadingStore } from "./active-heading-store.ts";
import type {
  DocumentConflictState,
  useDocumentDetailMutations,
} from "./useDocumentDetailMutations.ts";

export interface AutosaveFlightState {
  inFlight: boolean;
  pendingMarkdown: string | null;
  latestAckVersion: number;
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
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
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

  const effectiveSessionKey = editorSessionKey ?? documentId ?? "__draft__";

  const hasConflict = Boolean(conflict);
  const conflictServerDoc = conflict?.serverDoc ?? null;

  const canonicalEditorBody = useMemo(
    () => (doc ? stripLeadingDuplicateTitle(doc.contentMarkdown, doc.title) : ""),
    [doc],
  );

  const docRef = useRef(doc);
  const documentIdRef = useRef(documentId);
  const isDirtyRef = useRef(isDirty);
  const conflictRef = useRef(conflict);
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
    activeHeadingStore,
    effectiveSessionKey,
    latestDraftRef,
    mode,
    primaryScrollRef,
    setAutosaveStatus,
    setConflict,
    setDraftMarkdown,
    setEditorMode,
    setFindOpen,
    setIsDirty,
    setSelectedReaderQuote,
    setShowAgentDiff,
    setViewModeOverride,
    tocJumpLockUntilRef,
  ]);

  const { mutateAsync: triggerSaveDocumentAsync } = saveMutation;
  const saveMutateAsyncRef = useRef(triggerSaveDocumentAsync);

  const flightRef = useRef<{
    docId: DocumentId | undefined;
    state: AutosaveFlightState;
    pendingSilent: boolean;
    activePromise: Promise<boolean> | null;
    disposed: boolean;
  }>({
    docId: documentId,
    state: {
      inFlight: false,
      pendingMarkdown: null,
      latestAckVersion: doc && doc.id === documentId ? doc.version : 0,
    },
    pendingSilent: true,
    activePromise: null,
    disposed: false,
  });

  const lastSeenSaveDataRef = useRef<DocumentRecord | undefined>(saveMutation.data);

  useLayoutEffect(() => {
    docRef.current = doc;
    documentIdRef.current = documentId;
    isDirtyRef.current = isDirty;
    conflictRef.current = conflict;
    saveMutateAsyncRef.current = triggerSaveDocumentAsync;
    if (onSaveAckRef) {
      onSaveAckRef.current = (updated) => {
        if (flightRef.current.docId !== updated.id) return;
        flightRef.current.state.latestAckVersion = Math.max(
          flightRef.current.state.latestAckVersion,
          updated.version,
        );
        lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(
          updated.contentMarkdown,
          updated.title,
        );
      };
    }
    if (
      saveMutation.data &&
      saveMutation.data !== lastSeenSaveDataRef.current &&
      saveMutation.data.id === documentId &&
      flightRef.current.docId === documentId
    ) {
      lastSeenSaveDataRef.current = saveMutation.data;
      flightRef.current.state.latestAckVersion = Math.max(
        flightRef.current.state.latestAckVersion,
        saveMutation.data.version,
      );
      lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(
        saveMutation.data.contentMarkdown,
        saveMutation.data.title,
      );
    }
  });

  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
  const unloadCtxRef = useRef({
    doc,
    isReadOnly,
    hasConflict,
    canonicalEditorBody,
    isDirty,
  });
  useLayoutEffect(() => {
    unloadCtxRef.current = { doc, isReadOnly, hasConflict, canonicalEditorBody, isDirty };
  }, [canonicalEditorBody, doc, hasConflict, isDirty, isReadOnly]);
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

  useEffect(() => {
    if (
      recoveredCommittedMarkdownRef.current !== null &&
      canonicalEditorBody === recoveredCommittedMarkdownRef.current
    ) {
      recoveredCommittedMarkdownRef.current = null;
    }
    if (doc && documentIdRef.current && doc.kind !== "outline" && !wroteEmergencyThisMountRef.current) {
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
    if (
      recoveredCommittedMarkdownRef.current !== null &&
      latestDraftRef.current === recoveredCommittedMarkdownRef.current
    ) {
      return;
    }
    if (!doc || isDirty || hasConflict || (!documentIdRef.current && doc.version === 0)) return;
    const divergedBeforeDirtyFlag =
      lastCleanServerBodyRef.current !== null &&
      latestDraftRef.current !== lastCleanServerBodyRef.current &&
      latestDraftRef.current !== canonicalEditorBody;
    if (divergedBeforeDirtyFlag) return;
    lastCleanServerBodyRef.current = canonicalEditorBody;
    latestDraftRef.current = canonicalEditorBody;
    setDraftMarkdown(canonicalEditorBody);
  }, [
    canonicalEditorBody,
    doc,
    hasConflict,
    isDirty,
    latestDraftRef,
    setAutosaveStatus,
    setDraftMarkdown,
    setIsDirty,
    workspaceScope,
  ]);

  useEffect(() => {
    if (
      !doc ||
      doc.kind === "outline" ||
      !documentId ||
      isReadOnly ||
      hasConflict ||
      wroteEmergencyThisMountRef.current
    ) {
      return;
    }
    const emergency = readStoredEmergencyArticleDraft(workspaceScope, documentId);
    if (!emergency) return;
    if (emergency.contentMarkdown === canonicalEditorBody) {
      clearStoredEmergencyArticleDraft(workspaceScope, documentId);
      return;
    }
    const recoveryKey = `${documentId}:${emergency.updatedAt}:${doc.version}`;
    if (recoveredEmergencyKeyRef.current === recoveryKey) return;

    const isOffline =
      (typeof navigator !== "undefined" && navigator.onLine === false) ||
      syncCtx?.engine?.getState().online === false;

    if (isOffline) {
      const engine = syncCtx?.engine;
      if (!engine) return;
      recoveredEmergencyKeyRef.current = recoveryKey;
      recoveredCommittedMarkdownRef.current = emergency.contentMarkdown;
      void saveMutation
        .mutateAsync({
          targetDocId: documentId,
          markdown: emergency.contentMarkdown,
          expectedVersion: doc.version,
          silent: true,
        })
        .then(async () => {
          await engine.flushLocalDraftsNow();
          clearStoredEmergencyArticleDraft(workspaceScope, documentId);
          if (latestDraftRef.current === emergency.contentMarkdown) {
            lastCleanServerBodyRef.current = emergency.contentMarkdown;
            setIsDirty(false);
            setAutosaveStatus("saved");
          }
        })
        .catch(() => {
          recoveredEmergencyKeyRef.current = null;
          recoveredCommittedMarkdownRef.current = null;
        });
      return;
    }

    recoveredEmergencyKeyRef.current = recoveryKey;
    recoveredCommittedMarkdownRef.current = emergency.contentMarkdown;
    void client.documents
      .get(documentId)
      .catch(() => doc)
      .then((latest) => {
        const latestBody = stripLeadingDuplicateTitle(latest.contentMarkdown, latest.title);
        if (latestBody === emergency.contentMarkdown || latest.contentMarkdown === emergency.contentMarkdown) {
          clearStoredEmergencyArticleDraft(workspaceScope, documentId);
          queryClient.setQueryData(inkadeQueryKeys.document(latest.id), latest);
          if (latestDraftRef.current === emergency.contentMarkdown) {
            lastCleanServerBodyRef.current = latestBody;
            setIsDirty(false);
            setAutosaveStatus("saved");
          }
          return;
        }
        const expectedVersion =
          latestBody === emergency.cleanMarkdown ? latest.version : emergency.baseVersion;
        return saveMutation
          .mutateAsync({
            targetDocId: documentId,
            markdown: emergency.contentMarkdown,
            expectedVersion,
            silent: true,
          })
          .then(() => {
            clearStoredEmergencyArticleDraft(workspaceScope, documentId);
            if (latestDraftRef.current === emergency.contentMarkdown) {
              lastCleanServerBodyRef.current = emergency.contentMarkdown;
              setIsDirty(false);
              setAutosaveStatus("saved");
            }
          });
      })
      .catch(() => {
        recoveredEmergencyKeyRef.current = null;
        recoveredCommittedMarkdownRef.current = null;
      });
  }, [
    canonicalEditorBody,
    client.documents,
    doc,
    documentId,
    hasConflict,
    isReadOnly,
    latestDraftRef,
    queryClient,
    saveMutation,
    setAutosaveStatus,
    setIsDirty,
    syncCtx?.engine,
    workspaceScope,
  ]);

  useEventListener("beforeunload", (event: BeforeUnloadEvent) => {
    if (!isDirty) return;
    event.preventDefault();
    event.returnValue = "";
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
        latestAckVersion: doc && doc.id === documentId ? doc.version : 0,
      };
      flight.pendingSilent = true;
      flight.activePromise = null;
      lastCleanServerBodyRef.current = doc?.id === documentId ? canonicalEditorBody : null;
      lastSeenSaveDataRef.current = saveMutation.data;
      return;
    }
    if (doc && doc.id === documentId && doc.version > flight.state.latestAckVersion) {
      const draftDiverged =
        lastCleanServerBodyRef.current !== null &&
        latestDraftRef.current !== lastCleanServerBodyRef.current &&
        latestDraftRef.current !== canonicalEditorBody;
      const isCleanSynced =
        !isDirtyRef.current &&
        !conflictRef.current &&
        !flight.state.inFlight &&
        flight.state.pendingMarkdown === null &&
        !draftDiverged;

      if (isCleanSynced) {
        flight.state.latestAckVersion = doc.version;
        lastCleanServerBodyRef.current = canonicalEditorBody;
      } else if (
        !flight.state.inFlight &&
        (isDirtyRef.current || draftDiverged || flight.state.pendingMarkdown !== null)
      ) {
        setConflict({ serverDoc: doc });
        setAutosaveStatus("unsaved");
      }
    } else if (
      doc &&
      doc.id === documentId &&
      !isDirtyRef.current &&
      !conflictRef.current &&
      !flight.state.inFlight &&
      flight.state.pendingMarkdown === null &&
      latestDraftRef.current === canonicalEditorBody
    ) {
      lastCleanServerBodyRef.current = canonicalEditorBody;
    }
  }, [
    canonicalEditorBody,
    doc,
    documentId,
    hasConflict,
    isDirty,
    latestDraftRef,
    saveMutation.data,
    setAutosaveStatus,
    setConflict,
  ]);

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
      const currentConflict = conflictRef.current;
      const isConflictKeepMine =
        Boolean(currentConflict) &&
        payload.silent === false &&
        currentConflict?.serverDoc?.version === payload.expectedVersion;

      if (currentConflict && !isConflictKeepMine) {
        return Promise.resolve(false);
      }

      if (
        payload.expectedVersion > flight.state.latestAckVersion &&
        (flight.state.latestAckVersion === 0 || isConflictKeepMine)
      ) {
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
            lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(
              updated.contentMarkdown,
              updated.title,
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
            const currentDoc = docRef.current;
            if (
              !flight.disposed &&
              currentDoc &&
              currentDoc.id === payload.targetDocId &&
              currentDoc.version > flight.state.latestAckVersion &&
              isDirtyRef.current &&
              !conflictRef.current
            ) {
              setConflict({ serverDoc: currentDoc });
              setAutosaveStatus("unsaved");
            }
          }
        }
      };

      const promise = runLoop();
      flight.activePromise = promise;
      return promise;
    },
    [setAutosaveStatus, setConflict],
  );

  const autosaveDocId = documentId ?? null;
  const autosaveDocVersion = doc && documentId && doc.id === documentId ? doc.version : null;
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
  const debouncedAutosave = useDebounceCallback(runDebouncedAutosave, autosaveDebounceMs);

  useEffect(() => {
    const staleServerAhead =
      autosaveDocVersion !== null &&
      flightRef.current.state.latestAckVersion > 0 &&
      autosaveDocVersion > flightRef.current.state.latestAckVersion &&
      !flightRef.current.state.inFlight;
    if (
      !editing ||
      !isDirty ||
      hasConflict ||
      !autosaveDocId ||
      autosaveDocVersion === null ||
      staleServerAhead
    ) {
      debouncedAutosave.cancel();
      return;
    }
    setAutosaveStatus(flightRef.current.state.inFlight ? "saving" : "unsaved");
    debouncedAutosave({
      targetDocId: autosaveDocId,
      markdown: draftMarkdown,
      expectedVersion: flightRef.current.state.latestAckVersion || autosaveDocVersion,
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

  useRegisterActiveEditorRebase(
    documentId,
    useCallback(
      (event: ActiveEditorRebaseEvent) => {
        if (!documentId || event.documentId !== documentId) {
          return { applied: false };
        }
        const currentMd = editorRef.current?.flushMarkdown() ?? latestDraftRef.current;
        const currentSha = sha256Hex(currentMd);
        if (currentSha !== event.expectedBaseSha256) {
          return { applied: false, currentSha256: currentSha };
        }
        debouncedAutosave.cancel();
        latestDraftRef.current = event.mergedContentMarkdown;
        setDraftMarkdown(event.mergedContentMarkdown);
        flightRef.current.state.latestAckVersion = Math.max(
          flightRef.current.state.latestAckVersion,
          event.mergedVersion,
        );
        setIsDirty(false);
        setAutosaveStatus("saved");
        queryClient.setQueryData<DocumentRecord | undefined>(
          inkadeQueryKeys.document(documentId),
          (prev) =>
            prev
              ? {
                  ...prev,
                  contentMarkdown: event.mergedContentMarkdown,
                  version: event.mergedVersion,
                }
              : prev,
        );
        return { applied: true, currentSha256: sha256Hex(event.mergedContentMarkdown) };
      },
      [
        debouncedAutosave,
        documentId,
        editorRef,
        latestDraftRef,
        queryClient,
        setAutosaveStatus,
        setDraftMarkdown,
        setIsDirty,
      ],
    ),
  );

  const handleImmediateSave = useCallback(
    (markdown: string, expectedVersion: number) => {
      if (!documentId) return;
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
    if (!doc || !documentId || isReadOnly) return true;
    if (
      conflictRef.current ||
      (flightRef.current.state.latestAckVersion > 0 &&
        doc.version > flightRef.current.state.latestAckVersion)
    ) {
      return false;
    }
    debouncedAutosave.cancel();
    const markdown = editorRef.current?.flushMarkdown() ?? latestDraftRef.current;
    latestDraftRef.current = markdown;
    return enqueueSingleFlightSave({
      targetDocId: documentId,
      markdown,
      expectedVersion: flightRef.current.state.latestAckVersion || doc.version,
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

  const flushArticleDraftOnUnload = useCallback((): void => {
    const {
      doc: currentDoc,
      isReadOnly: currentReadOnly,
      hasConflict: currentHasConflict,
      canonicalEditorBody: currentCanonicalBody,
      isDirty: currentDirty,
    } = unloadCtxRef.current;
    const currentDocId = documentIdRef.current;
    if (
      !currentDoc ||
      !currentDocId ||
      currentDoc.kind === "outline" ||
      currentReadOnly ||
      currentHasConflict
    ) {
      return;
    }

    const cleanBody = lastCleanServerBodyRef.current ?? currentCanonicalBody;
    const hasPendingEditorChanges = editorRef.current?.hasPendingChanges?.() ?? false;
    const hasSyncDraftDivergence =
      lastCleanServerBodyRef.current !== null &&
      latestDraftRef.current !== lastCleanServerBodyRef.current;
    if (!currentDirty && !hasPendingEditorChanges && !hasSyncDraftDivergence) {
      return;
    }

    const flushedMarkdown = editorRef.current
      ? editorRef.current.flushMarkdown()
      : latestDraftRef.current;
    if (flushedMarkdown === cleanBody) {
      return;
    }
    const signature = `${currentDocId}:${currentDoc.version}:${flushedMarkdown}`;
    if (lastUnloadFlushSignatureRef.current === signature) {
      return;
    }
    lastUnloadFlushSignatureRef.current = signature;

    debouncedAutosave.cancel();
    latestDraftRef.current = flushedMarkdown;
    wroteEmergencyThisMountRef.current = true;

    writeStoredEmergencyArticleDraft(workspaceScope, {
      documentId: currentDocId,
      baseVersion: currentDoc.version,
      cleanMarkdown: cleanBody,
      contentMarkdown: flushedMarkdown,
      updatedAt: new Date().toISOString(),
    });

    const isOffline =
      (typeof navigator !== "undefined" && navigator.onLine === false) ||
      syncCtx?.engine?.getState().online === false;

    const enqueueToSyncEngine = (): void => {
      if (!syncCtx?.engine) return;
      syncCtx.engine.enqueueDraftContent({
        documentId: currentDocId,
        baseVersion: currentDoc.version,
        contentMarkdown: flushedMarkdown,
      });
      void syncCtx.engine.flushLocalDraftsNow().catch(() => undefined);
    };

    if (!isOffline) {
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
              lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(
                updated.contentMarkdown,
                updated.title,
              );
              setIsDirty(false);
              setAutosaveStatus("saved");
            }
          })
          .catch((err) => {
            if (syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)) {
              enqueueToSyncEngine();
            }
          });
        return;
      }
    }

    enqueueToSyncEngine();
  }, [
    client,
    debouncedAutosave,
    editorRef,
    latestDraftRef,
    queryClient,
    setAutosaveStatus,
    setIsDirty,
    syncCtx?.engine,
    workspaceScope,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleUnloadFlush = (): void => {
      flushArticleDraftOnUnload();
    };
    const handleVisibilityChange = (): void => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "hidden") {
        flushArticleDraftOnUnload();
      } else {
        lastUnloadFlushSignatureRef.current = null;
      }
    };
    const handlePageShow = (): void => {
      lastUnloadFlushSignatureRef.current = null;
    };
    window.addEventListener("beforeunload", handleUnloadFlush);
    window.addEventListener("pagehide", handleUnloadFlush);
    window.addEventListener("pageshow", handlePageShow);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      window.removeEventListener("beforeunload", handleUnloadFlush);
      window.removeEventListener("pagehide", handleUnloadFlush);
      window.removeEventListener("pageshow", handlePageShow);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [flushArticleDraftOnUnload]);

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
