import {
  sha256Hex,
  stripLeadingDuplicateTitle,
  type DocumentAutosaveStatus,
  type DocumentId,
  type DocumentRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { ArticleEditorHandle } from "@inkade/editor";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useRegisterActiveEditorRebase,
  type SingleFlightSaveResult,
} from "@inkade/client-runtime";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useDebounceCallback } from "usehooks-ts";
import {
  useUnsavedBlockerOwner,
  useUnsavedChangesBlocker,
} from "../shell/navigation.ts";
import {
  createAutosaveFlightController,
  type AutosaveFlightController,
  type AutosaveFlightState,
  type SavePayload,
} from "./document-autosave-flight.ts";
import type {
  DocumentConflictState,
  useDocumentDetailMutations,
} from "./useDocumentDetailMutations.ts";
import { isQueuedDocumentSaveResult } from "./useDocumentSaveAndOutlineMutations.ts";

export type { AutosaveFlightState };

export interface UseDocumentSingleFlightAutosaveOptions {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly editing: boolean;
  readonly isReadOnly: boolean;
  readonly draftMarkdown: string;
  readonly canonicalEditorBody: string;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastCleanServerMarkdownRef?: React.MutableRefObject<string | null> | undefined;
  readonly isDirty: boolean;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
  readonly conflict: DocumentConflictState | null;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly saveMutation: ReturnType<typeof useDocumentDetailMutations>["saveMutation"];
  readonly onSaveAckRef?: React.MutableRefObject<((updated: DocumentRecord) => void) | null> | undefined;
  readonly autosaveDebounceMs: number;
}

interface FlightSyncContext {
  readonly flight: AutosaveFlightController;
  readonly doc: DocumentRecord | null;
  readonly documentId?: DocumentId | undefined;
  readonly canonicalEditorBody: string;
  readonly saveMutationData: DocumentRecord | undefined;
  readonly lastSeenSaveDataRef: React.MutableRefObject<DocumentRecord | undefined>;
  readonly isDirtyRef: React.MutableRefObject<boolean>;
  readonly conflictRef: React.MutableRefObject<DocumentConflictState | null>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastCleanServerMarkdownRef: React.MutableRefObject<string | null>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
}

function resetAutosaveFlightForDocument(ctx: FlightSyncContext): void {
  const { flight, doc, documentId, canonicalEditorBody } = ctx;
  const matchesDoc = doc !== null && doc.id === documentId;
  flight.docId = documentId;
  flight.latestAckVersion = matchesDoc ? doc.version : 0;
  flight.queue.reset(documentId ?? null);
  ctx.lastCleanServerBodyRef.current =
    matchesDoc && ctx.latestDraftRef.current === canonicalEditorBody ? canonicalEditorBody : null;
  ctx.lastCleanServerMarkdownRef.current = matchesDoc ? doc.contentMarkdown : null;
  ctx.lastSeenSaveDataRef.current = ctx.saveMutationData;
}

function reconcileNewerServerDoc(ctx: FlightSyncContext, doc: DocumentRecord): void {
  const { flight, canonicalEditorBody } = ctx;
  const queueState = flight.queue.getState();
  if (flight.latestAckVersion === 0) {
    flight.latestAckVersion = doc.version;
    ctx.lastCleanServerMarkdownRef.current = doc.contentMarkdown;
    if (!ctx.isDirtyRef.current && ctx.latestDraftRef.current === canonicalEditorBody) {
      ctx.lastCleanServerBodyRef.current = canonicalEditorBody;
    }
    return;
  }
  const serverContentChanged =
    ctx.lastCleanServerMarkdownRef.current === null ||
    doc.contentMarkdown !== ctx.lastCleanServerMarkdownRef.current;
  if (!serverContentChanged) {
    // Pure metadata/title updates advance `doc.version` without changing contentMarkdown;
    // converge `latestAckVersion` silently so tag/property edits never block body autosave.
    flight.latestAckVersion = doc.version;
    ctx.lastCleanServerMarkdownRef.current = doc.contentMarkdown;
    if (!ctx.isDirtyRef.current && !ctx.conflictRef.current && !queueState.inFlight && !queueState.hasPending) {
      ctx.lastCleanServerBodyRef.current = canonicalEditorBody;
    }
    return;
  }
  const draftDiverged =
    ctx.lastCleanServerBodyRef.current !== null &&
    ctx.latestDraftRef.current !== ctx.lastCleanServerBodyRef.current &&
    ctx.latestDraftRef.current !== canonicalEditorBody;
  const isCleanSynced =
    !ctx.isDirtyRef.current &&
    !ctx.conflictRef.current &&
    !queueState.inFlight &&
    !queueState.hasPending &&
    !draftDiverged;
  if (isCleanSynced) {
    flight.latestAckVersion = doc.version;
    ctx.lastCleanServerBodyRef.current = canonicalEditorBody;
    ctx.lastCleanServerMarkdownRef.current = doc.contentMarkdown;
  } else if (!queueState.inFlight && (ctx.isDirtyRef.current || draftDiverged || queueState.hasPending)) {
    ctx.setConflict({ serverDoc: doc });
    ctx.setAutosaveStatus("unsaved");
  }
}

function syncCleanServerBaselines(ctx: FlightSyncContext, doc: DocumentRecord): void {
  const queueState = ctx.flight.queue.getState();
  const isIdleClean =
    !ctx.isDirtyRef.current &&
    !ctx.conflictRef.current &&
    !queueState.inFlight &&
    !queueState.hasPending &&
    ctx.latestDraftRef.current === ctx.canonicalEditorBody;
  const contentMatches =
    ctx.lastCleanServerMarkdownRef.current === null ||
    doc.contentMarkdown === ctx.lastCleanServerMarkdownRef.current;
  if (isIdleClean && contentMatches) {
    ctx.lastCleanServerBodyRef.current = ctx.canonicalEditorBody;
    ctx.lastCleanServerMarkdownRef.current = doc.contentMarkdown;
  }
}

function syncAutosaveVersionWithDoc(ctx: FlightSyncContext): void {
  if (ctx.flight.docId !== ctx.documentId) {
    resetAutosaveFlightForDocument(ctx);
    return;
  }
  const { doc, documentId, flight } = ctx;
  if (!doc || doc.id !== documentId) return;
  if (doc.version > flight.latestAckVersion) {
    reconcileNewerServerDoc(ctx, doc);
    return;
  }
  syncCleanServerBaselines(ctx, doc);
}

function useAutosaveVersionAndScheduleEffects(args: {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly editing: boolean;
  readonly draftMarkdown: string;
  readonly canonicalEditorBody: string;
  readonly isDirty: boolean;
  readonly hasConflict: boolean;
  readonly saveMutationData: DocumentRecord | undefined;
  readonly ensureFlight: () => AutosaveFlightController;
  readonly lastSeenSaveDataRef: React.MutableRefObject<DocumentRecord | undefined>;
  readonly isDirtyRef: React.MutableRefObject<boolean>;
  readonly conflictRef: React.MutableRefObject<DocumentConflictState | null>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastCleanServerMarkdownRef: React.MutableRefObject<string | null>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
  readonly debouncedAutosave: ReturnType<
    typeof useDebounceCallback<(payload: Omit<SavePayload, "silent">) => void>
  >;
}): void {
  const {
    documentId, doc, editing, draftMarkdown, canonicalEditorBody, isDirty, hasConflict,
    saveMutationData, ensureFlight, lastSeenSaveDataRef, isDirtyRef, conflictRef, latestDraftRef,
    lastCleanServerBodyRef, lastCleanServerMarkdownRef, setConflict, setAutosaveStatus, debouncedAutosave,
  } = args;

  useEffect(() => {
    const flight = ensureFlight();
    flight.queue.activate();
    return () => {
      flight.queue.dispose();
    };
  }, [ensureFlight]);

  useEffect(() => {
    syncAutosaveVersionWithDoc({
      flight: ensureFlight(),
      doc,
      documentId,
      canonicalEditorBody,
      saveMutationData,
      lastSeenSaveDataRef,
      isDirtyRef,
      conflictRef,
      latestDraftRef,
      lastCleanServerBodyRef,
      lastCleanServerMarkdownRef,
      setConflict,
      setAutosaveStatus,
    });
  }, [canonicalEditorBody, conflictRef, doc, documentId, ensureFlight, hasConflict, isDirty, isDirtyRef, lastCleanServerBodyRef, lastCleanServerMarkdownRef, lastSeenSaveDataRef, latestDraftRef, saveMutationData, setAutosaveStatus, setConflict]);

  const autosaveDocId = documentId ?? null;
  const autosaveDocVersion = doc && documentId && doc.id === documentId ? doc.version : null;

  useEffect(() => {
    const flight = ensureFlight();
    const queueState = flight.queue.getState();
    const serverContentChanged =
      doc !== null &&
      doc.id === documentId &&
      (lastCleanServerMarkdownRef.current === null ||
        doc.contentMarkdown !== lastCleanServerMarkdownRef.current);
    const staleServerAhead =
      autosaveDocVersion !== null &&
      flight.latestAckVersion > 0 &&
      autosaveDocVersion > flight.latestAckVersion &&
      serverContentChanged &&
      !queueState.inFlight;
    if (!editing || !isDirty || hasConflict || !autosaveDocId || autosaveDocVersion === null || staleServerAhead) {
      debouncedAutosave.cancel();
      return;
    }
    setAutosaveStatus(queueState.inFlight ? "saving" : "unsaved");
    const nextExpectedVersion =
      !serverContentChanged && autosaveDocVersion > flight.latestAckVersion
        ? autosaveDocVersion
        : (flight.latestAckVersion || autosaveDocVersion);
    debouncedAutosave({
      targetDocId: autosaveDocId,
      markdown: draftMarkdown,
      expectedVersion: nextExpectedVersion,
      ...(lastCleanServerMarkdownRef.current !== null
        ? { baseCleanMarkdown: lastCleanServerMarkdownRef.current }
        : {}),
    });
  }, [autosaveDocId, autosaveDocVersion, debouncedAutosave, doc, documentId, draftMarkdown, editing, ensureFlight, hasConflict, isDirty, lastCleanServerMarkdownRef, setAutosaveStatus]);

  useEffect(() => {
    debouncedAutosave.cancel();
    return () => debouncedAutosave.cancel();
  }, [debouncedAutosave, documentId]);
}

function useAutosaveRebaseAndLeaveBlocker(args: {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly docRef: React.MutableRefObject<DocumentRecord | null>;
  readonly isReadOnly: boolean;
  readonly isDirty: boolean;
  readonly canonicalEditorBody: string;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastCleanServerMarkdownRef: React.MutableRefObject<string | null>;
  readonly conflictRef: React.MutableRefObject<DocumentConflictState | null>;
  readonly ensureFlight: () => AutosaveFlightController;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
  readonly cancelDebouncedAutosave: () => void;
  readonly enqueueSingleFlightSave: (payload: SavePayload) => Promise<SingleFlightSaveResult<DocumentRecord>>;
}): void {
  const {
    documentId, doc, docRef, isReadOnly, isDirty, canonicalEditorBody, editorRef, latestDraftRef,
    lastCleanServerBodyRef, lastCleanServerMarkdownRef, conflictRef, ensureFlight, setDraftMarkdown, setIsDirty, setAutosaveStatus,
    cancelDebouncedAutosave, enqueueSingleFlightSave,
  } = args;
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();

  useRegisterActiveEditorRebase(
    documentId,
    useCallback(
      (event: ActiveEditorRebaseEvent) => {
        if (!documentId || event.documentId !== documentId) return { applied: false };
        const currentMd = editorRef.current?.flushMarkdown() ?? latestDraftRef.current;
        const currentSha = sha256Hex(currentMd);
        if (currentSha !== event.expectedBaseSha256) return { applied: false, currentSha256: currentSha };
        cancelDebouncedAutosave();
        latestDraftRef.current = event.mergedContentMarkdown;
        setDraftMarkdown(event.mergedContentMarkdown);
        const flight = ensureFlight();
        flight.latestAckVersion = Math.max(flight.latestAckVersion, event.mergedVersion);
        lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(
          event.mergedContentMarkdown,
          docRef.current?.title ?? "",
        );
        lastCleanServerMarkdownRef.current = event.mergedContentMarkdown;
        setIsDirty(false);
        setAutosaveStatus("saved");
        queryClient.setQueryData<DocumentRecord | undefined>(inkadeQueryKeys.document(documentId), (prev) =>
          prev ? { ...prev, contentMarkdown: event.mergedContentMarkdown, version: event.mergedVersion } : prev,
        );
        return { applied: true, currentSha256: sha256Hex(event.mergedContentMarkdown) };
      },
      [cancelDebouncedAutosave, docRef, documentId, editorRef, ensureFlight, lastCleanServerBodyRef, lastCleanServerMarkdownRef, latestDraftRef, queryClient, setAutosaveStatus, setDraftMarkdown, setIsDirty],
    ),
  );

  const handleSaveForLeave = useCallback(async (): Promise<boolean> => {
    if (!doc || !documentId || isReadOnly) return true;
    const flight = ensureFlight();
    const serverContentChanged =
      lastCleanServerMarkdownRef.current === null ||
      doc.contentMarkdown !== lastCleanServerMarkdownRef.current;
    if (
      conflictRef.current ||
      (flight.latestAckVersion > 0 && doc.version > flight.latestAckVersion && serverContentChanged)
    ) {
      return false;
    }
    cancelDebouncedAutosave();
    const markdown = editorRef.current?.flushMarkdown() ?? latestDraftRef.current;
    latestDraftRef.current = markdown;
    const expectedVersion = !serverContentChanged
      ? Math.max(flight.latestAckVersion, doc.version)
      : (flight.latestAckVersion || doc.version);
    const result = await enqueueSingleFlightSave({
      targetDocId: documentId,
      markdown,
      expectedVersion,
      ...(lastCleanServerMarkdownRef.current !== null
        ? { baseCleanMarkdown: lastCleanServerMarkdownRef.current }
        : {}),
      silent: true,
    });
    return result.ok;
  }, [cancelDebouncedAutosave, conflictRef, doc, documentId, editorRef, enqueueSingleFlightSave, ensureFlight, isReadOnly, lastCleanServerMarkdownRef, latestDraftRef]);

  const handleDiscardForLeave = useCallback((): void => {
    cancelDebouncedAutosave();
    ensureFlight().queue.clearPending();
    latestDraftRef.current = canonicalEditorBody;
    setDraftMarkdown(canonicalEditorBody);
    setIsDirty(false);
    setAutosaveStatus("idle");
  }, [cancelDebouncedAutosave, canonicalEditorBody, ensureFlight, latestDraftRef, setAutosaveStatus, setDraftMarkdown, setIsDirty]);

  const blockerOwner = useUnsavedBlockerOwner();
  const navBlockerOptions = useMemo(
    () => ({
      owner: blockerOwner,
      onSaveAndLeave: handleSaveForLeave,
      onDiscardAndLeave: handleDiscardForLeave,
    }),
    [blockerOwner, handleDiscardForLeave, handleSaveForLeave],
  );
  useUnsavedChangesBlocker(isDirty && !isReadOnly, t("document.unsavedConfirmMessage"), navBlockerOptions);
}

function useSyncedAutosaveFlightRefs({
  documentId,
  doc,
  isDirty,
  conflict,
  triggerSaveDocumentAsync,
  saveMutationData,
  lastCleanServerBodyRef,
  lastCleanServerMarkdownRef,
  setAutosaveStatus,
  setConflict,
  onSaveAckRef,
}: {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly isDirty: boolean;
  readonly conflict: DocumentConflictState | null;
  readonly triggerSaveDocumentAsync: ReturnType<typeof useDocumentDetailMutations>["saveMutation"]["mutateAsync"];
  readonly saveMutationData: DocumentRecord | undefined;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastCleanServerMarkdownRef: React.MutableRefObject<string | null>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly onSaveAckRef?: React.MutableRefObject<((updated: DocumentRecord) => void) | null> | undefined;
}) {
  const docRef = useRef(doc);
  const initialDocIdRef = useRef(documentId);
  const isDirtyRef = useRef(isDirty);
  const conflictRef = useRef(conflict);
  const saveMutateAsyncRef = useRef(triggerSaveDocumentAsync);
  const lastSeenSaveDataRef = useRef<DocumentRecord | undefined>(saveMutationData);
  const flightRef = useRef<AutosaveFlightController | null>(null);
  const ensureFlight = useCallback((): AutosaveFlightController => {
    if (flightRef.current === null) {
      const initialDocId = initialDocIdRef.current;
      flightRef.current = createAutosaveFlightController({
        initialDocId,
        initialAckVersion: docRef.current && docRef.current.id === initialDocId ? docRef.current.version : 0,
        saveMutateAsyncRef,
        docRef,
        isDirtyRef,
        conflictRef,
        lastCleanServerBodyRef,
        lastCleanServerMarkdownRef,
        setAutosaveStatus,
        setConflict,
      });
    }
    return flightRef.current;
  }, [lastCleanServerBodyRef, lastCleanServerMarkdownRef, setAutosaveStatus, setConflict]);

  useLayoutEffect(() => {
    docRef.current = doc;
    isDirtyRef.current = isDirty;
    conflictRef.current = conflict;
    saveMutateAsyncRef.current = triggerSaveDocumentAsync;
  }, [conflict, doc, isDirty, triggerSaveDocumentAsync]);

  useLayoutEffect(() => {
    if (!onSaveAckRef) return;
    onSaveAckRef.current = (updated) => {
      const flight = ensureFlight();
      if (flight.docId !== updated.id || isQueuedDocumentSaveResult(updated)) return;
      flight.latestAckVersion = Math.max(flight.latestAckVersion, updated.version);
      lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(updated.contentMarkdown, updated.title);
      lastCleanServerMarkdownRef.current = updated.contentMarkdown;
    };
  }, [ensureFlight, lastCleanServerBodyRef, lastCleanServerMarkdownRef, onSaveAckRef]);

  useLayoutEffect(() => {
    const flight = ensureFlight();
    if (
      saveMutationData &&
      saveMutationData !== lastSeenSaveDataRef.current &&
      saveMutationData.id === documentId &&
      flight.docId === documentId
    ) {
      lastSeenSaveDataRef.current = saveMutationData;
      if (!isQueuedDocumentSaveResult(saveMutationData)) {
        flight.latestAckVersion = Math.max(flight.latestAckVersion, saveMutationData.version);
        lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(saveMutationData.contentMarkdown, saveMutationData.title);
        lastCleanServerMarkdownRef.current = saveMutationData.contentMarkdown;
      }
    }
  }, [documentId, ensureFlight, lastCleanServerBodyRef, lastCleanServerMarkdownRef, saveMutationData]);

  return { docRef, isDirtyRef, conflictRef, lastSeenSaveDataRef, ensureFlight };
}

export function useDocumentSingleFlightAutosave(options: UseDocumentSingleFlightAutosaveOptions) {
  const {
    documentId, doc, editing, isReadOnly, draftMarkdown, canonicalEditorBody, setDraftMarkdown,
    latestDraftRef, lastCleanServerBodyRef, isDirty, setIsDirty, setAutosaveStatus, conflict,
    setConflict, editorRef, saveMutation, onSaveAckRef, autosaveDebounceMs,
  } = options;
  const fallbackCleanServerMarkdownRef = useRef<string | null>(
    doc && doc.id === documentId ? doc.contentMarkdown : null,
  );
  const lastCleanServerMarkdownRef =
    options.lastCleanServerMarkdownRef ?? fallbackCleanServerMarkdownRef;
  const { mutateAsync: triggerSaveDocumentAsync, data: saveMutationData } = saveMutation;
  const { docRef, isDirtyRef, conflictRef, lastSeenSaveDataRef, ensureFlight } = useSyncedAutosaveFlightRefs({
    documentId, doc, isDirty, conflict, triggerSaveDocumentAsync, saveMutationData,
    lastCleanServerBodyRef, lastCleanServerMarkdownRef, setAutosaveStatus, setConflict, onSaveAckRef,
  });

  const enqueueSingleFlightSave = useCallback(
    (payload: SavePayload): Promise<SingleFlightSaveResult<DocumentRecord>> => {
      const flight = ensureFlight();
      if (flight.queue.getState().disposed || payload.targetDocId !== flight.docId) {
        return Promise.resolve({ ok: false, status: "cancelled" });
      }
      const currentConflict = conflictRef.current;
      const isConflictKeepMine =
        Boolean(currentConflict) &&
        payload.silent === false &&
        currentConflict?.serverDoc?.version === payload.expectedVersion;
      if (currentConflict && !isConflictKeepMine) {
        return Promise.resolve({ ok: false, status: "cancelled" });
      }
      if (
        payload.expectedVersion > flight.latestAckVersion &&
        (flight.latestAckVersion === 0 || isConflictKeepMine)
      ) {
        flight.latestAckVersion = payload.expectedVersion;
      }
      const resolvedConflictToken = isConflictKeepMine
        ? (payload.resolveConflictToken ?? currentConflict?.conflictToken)
        : undefined;
      const resolvedConflictVersion = isConflictKeepMine
        ? (payload.resolveConflictVersion ?? currentConflict?.serverDoc?.version)
        : undefined;
      const effectivePayload: SavePayload = {
        ...payload,
        ...(resolvedConflictToken !== undefined ? { resolveConflictToken: resolvedConflictToken } : {}),
        ...(resolvedConflictVersion !== undefined ? { resolveConflictVersion: resolvedConflictVersion } : {}),
      };
      if (flight.queue.getState().inFlight) {
        setAutosaveStatus("saving");
      }
      return flight.queue.enqueue(effectivePayload);
    },
    [conflictRef, ensureFlight, setAutosaveStatus],
  );

  const runDebouncedAutosave = useCallback(
    (payload: Omit<SavePayload, "silent">) => void enqueueSingleFlightSave({ ...payload, silent: true }),
    [enqueueSingleFlightSave],
  );
  const debouncedAutosave = useDebounceCallback(runDebouncedAutosave, autosaveDebounceMs);
  const cancelDebouncedAutosave = useCallback(() => debouncedAutosave.cancel(), [debouncedAutosave]);

  useAutosaveVersionAndScheduleEffects({
    documentId, doc, editing, draftMarkdown, canonicalEditorBody, isDirty, hasConflict: Boolean(conflict),
    saveMutationData, ensureFlight, lastSeenSaveDataRef, isDirtyRef, conflictRef, latestDraftRef,
    lastCleanServerBodyRef, lastCleanServerMarkdownRef, setConflict, setAutosaveStatus, debouncedAutosave,
  });
  useAutosaveRebaseAndLeaveBlocker({
    documentId, doc, docRef, isReadOnly, isDirty, canonicalEditorBody, editorRef, latestDraftRef,
    lastCleanServerBodyRef, lastCleanServerMarkdownRef, conflictRef, ensureFlight, setDraftMarkdown,
    setIsDirty, setAutosaveStatus, cancelDebouncedAutosave, enqueueSingleFlightSave,
  });

  const getLatestAckVersion = useCallback(
    (docId: DocumentId): number => {
      const flight = ensureFlight();
      return flight.docId === docId ? flight.latestAckVersion : 0;
    },
    [ensureFlight],
  );

  const handleImmediateSave = useCallback(
    (
      markdown: string,
      expectedVersion: number,
      saveOptions?: { readonly resolveConflictToken?: string | undefined },
    ) => {
      if (!documentId) return;
      cancelDebouncedAutosave();
      latestDraftRef.current = markdown;
      void enqueueSingleFlightSave({
        targetDocId: documentId,
        markdown,
        expectedVersion,
        ...(lastCleanServerMarkdownRef.current !== null
          ? { baseCleanMarkdown: lastCleanServerMarkdownRef.current }
          : {}),
        ...(saveOptions?.resolveConflictToken !== undefined
          ? { resolveConflictToken: saveOptions.resolveConflictToken }
          : {}),
        silent: false,
      });
    },
    [cancelDebouncedAutosave, documentId, enqueueSingleFlightSave, lastCleanServerMarkdownRef, latestDraftRef],
  );

  return { handleImmediateSave, cancelDebouncedAutosave, getLatestAckVersion, enqueueSingleFlightSave };
}
