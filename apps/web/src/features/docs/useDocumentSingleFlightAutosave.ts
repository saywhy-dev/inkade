import {
  sha256Hex,
  stripLeadingDuplicateTitle,
  type DocumentId,
  type DocumentRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { ArticleEditorHandle } from "@inkade/editor";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useRegisterActiveEditorRebase } from "@inkade/sdk/react";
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
  runSingleFlightSaveLoop,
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
  readonly lastAckedServerVersionRef?:
    | React.MutableRefObject<{ readonly docId: DocumentId; readonly version: number } | null>
    | undefined;
  readonly isDirty: boolean;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">
  >;
  readonly conflict: DocumentConflictState | null;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly saveMutation: ReturnType<typeof useDocumentDetailMutations>["saveMutation"];
  readonly onSaveAckRef?: React.MutableRefObject<((updated: DocumentRecord) => void) | null> | undefined;
  readonly autosaveDebounceMs: number;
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
  readonly flightRef: React.MutableRefObject<AutosaveFlightController>;
  readonly lastSeenSaveDataRef: React.MutableRefObject<DocumentRecord | undefined>;
  readonly isDirtyRef: React.MutableRefObject<boolean>;
  readonly conflictRef: React.MutableRefObject<DocumentConflictState | null>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastCleanServerMarkdownRef: React.MutableRefObject<string | null>;
  readonly lastAckedServerVersionRef?:
    | React.MutableRefObject<{ readonly docId: DocumentId; readonly version: number } | null>
    | undefined;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">
  >;
  readonly debouncedAutosave: ReturnType<
    typeof useDebounceCallback<(payload: Omit<SavePayload, "silent">) => void>
  >;
}): void {
  const {
    documentId, doc, editing, draftMarkdown, canonicalEditorBody, isDirty, hasConflict,
    saveMutationData, flightRef, lastSeenSaveDataRef, isDirtyRef, conflictRef, latestDraftRef,
    lastCleanServerBodyRef, lastCleanServerMarkdownRef, lastAckedServerVersionRef, setConflict, setAutosaveStatus, debouncedAutosave,
  } = args;

  useEffect(() => {
    const flight = flightRef.current;
    flight.disposed = false;
    return () => {
      flight.disposed = true;
    };
  }, [flightRef]);

  useEffect(() => {
    const flight = flightRef.current;
    if (flight.docId !== documentId) {
      flight.docId = documentId;
      flight.state = { inFlight: false, pendingMarkdown: null, latestAckVersion: doc && doc.id === documentId ? doc.version : 0 };
      flight.pendingSilent = true;
      flight.activePromise = null;
      lastCleanServerBodyRef.current =
        doc?.id === documentId && latestDraftRef.current === canonicalEditorBody
          ? canonicalEditorBody
          : null;
      lastCleanServerMarkdownRef.current = doc && doc.id === documentId ? doc.contentMarkdown : null;
      if (lastAckedServerVersionRef) {
        lastAckedServerVersionRef.current =
          doc && doc.id === documentId ? { docId: doc.id, version: doc.version } : null;
      }
      lastSeenSaveDataRef.current = saveMutationData;
      return;
    }
    if (doc && doc.id === documentId && doc.version > flight.state.latestAckVersion) {
      if (flight.state.latestAckVersion === 0) {
        flight.state.latestAckVersion = doc.version;
        if (lastAckedServerVersionRef) {
          lastAckedServerVersionRef.current = { docId: doc.id, version: doc.version };
        }
        lastCleanServerMarkdownRef.current = doc.contentMarkdown;
        if (!isDirtyRef.current && latestDraftRef.current === canonicalEditorBody) {
          lastCleanServerBodyRef.current = canonicalEditorBody;
        }
        return;
      }
      const serverContentChanged =
        lastCleanServerMarkdownRef.current === null ||
        doc.contentMarkdown !== lastCleanServerMarkdownRef.current;
      if (!serverContentChanged) {
        // Pure metadata / title updates advance `doc.version` without changing contentMarkdown;
        // converge `latestAckVersion` silently so tag/property edits never block body autosave.
        flight.state.latestAckVersion = doc.version;
        if (lastAckedServerVersionRef) {
          lastAckedServerVersionRef.current = { docId: doc.id, version: doc.version };
        }
        lastCleanServerMarkdownRef.current = doc.contentMarkdown;
        if (
          !isDirtyRef.current &&
          !conflictRef.current &&
          !flight.state.inFlight &&
          flight.state.pendingMarkdown === null
        ) {
          lastCleanServerBodyRef.current = canonicalEditorBody;
        }
        return;
      }
      const draftDiverged =
        lastCleanServerBodyRef.current !== null &&
        latestDraftRef.current !== lastCleanServerBodyRef.current &&
        latestDraftRef.current !== canonicalEditorBody;
      const isCleanSynced =
        !isDirtyRef.current && !conflictRef.current && !flight.state.inFlight && flight.state.pendingMarkdown === null && !draftDiverged;
      if (isCleanSynced) {
        flight.state.latestAckVersion = doc.version;
        if (lastAckedServerVersionRef) {
          lastAckedServerVersionRef.current = { docId: doc.id, version: doc.version };
        }
        lastCleanServerBodyRef.current = canonicalEditorBody;
        lastCleanServerMarkdownRef.current = doc.contentMarkdown;
      } else if (!flight.state.inFlight && (isDirtyRef.current || draftDiverged || flight.state.pendingMarkdown !== null)) {
        setConflict({ serverDoc: doc });
        setAutosaveStatus("unsaved");
      }
    } else if (
      doc && doc.id === documentId && !isDirtyRef.current && !conflictRef.current &&
      !flight.state.inFlight && flight.state.pendingMarkdown === null && latestDraftRef.current === canonicalEditorBody &&
      (lastCleanServerMarkdownRef.current === null || doc.contentMarkdown === lastCleanServerMarkdownRef.current)
    ) {
      lastCleanServerBodyRef.current = canonicalEditorBody;
      lastCleanServerMarkdownRef.current = doc.contentMarkdown;
    }
  }, [canonicalEditorBody, conflictRef, doc, documentId, flightRef, hasConflict, isDirty, isDirtyRef, lastAckedServerVersionRef, lastCleanServerBodyRef, lastCleanServerMarkdownRef, lastSeenSaveDataRef, latestDraftRef, saveMutationData, setAutosaveStatus, setConflict]);

  const autosaveDocId = documentId ?? null;
  const autosaveDocVersion = doc && documentId && doc.id === documentId ? doc.version : null;

  useEffect(() => {
    const serverContentChanged =
      doc !== null &&
      doc.id === documentId &&
      (lastCleanServerMarkdownRef.current === null ||
        doc.contentMarkdown !== lastCleanServerMarkdownRef.current);
    const staleServerAhead =
      autosaveDocVersion !== null &&
      flightRef.current.state.latestAckVersion > 0 &&
      autosaveDocVersion > flightRef.current.state.latestAckVersion &&
      serverContentChanged &&
      !flightRef.current.state.inFlight;
    if (!editing || !isDirty || hasConflict || !autosaveDocId || autosaveDocVersion === null || staleServerAhead) {
      debouncedAutosave.cancel();
      return;
    }
    setAutosaveStatus(flightRef.current.state.inFlight ? "saving" : "unsaved");
    const nextExpectedVersion =
      !serverContentChanged && autosaveDocVersion > flightRef.current.state.latestAckVersion
        ? autosaveDocVersion
        : (flightRef.current.state.latestAckVersion || autosaveDocVersion);
    debouncedAutosave({
      targetDocId: autosaveDocId,
      markdown: draftMarkdown,
      expectedVersion: nextExpectedVersion,
      ...(lastCleanServerMarkdownRef.current !== null
        ? { baseCleanMarkdown: lastCleanServerMarkdownRef.current }
        : {}),
    });
  }, [autosaveDocId, autosaveDocVersion, debouncedAutosave, doc, documentId, draftMarkdown, editing, flightRef, hasConflict, isDirty, lastCleanServerMarkdownRef, setAutosaveStatus]);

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
  readonly lastAckedServerVersionRef?:
    | React.MutableRefObject<{ readonly docId: DocumentId; readonly version: number } | null>
    | undefined;
  readonly conflictRef: React.MutableRefObject<DocumentConflictState | null>;
  readonly flightRef: React.MutableRefObject<AutosaveFlightController>;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">
  >;
  readonly cancelDebouncedAutosave: () => void;
  readonly enqueueSingleFlightSave: (payload: SavePayload) => Promise<boolean>;
}): void {
  const {
    documentId, doc, docRef, isReadOnly, isDirty, canonicalEditorBody, editorRef, latestDraftRef,
    lastCleanServerBodyRef, lastCleanServerMarkdownRef, lastAckedServerVersionRef, conflictRef, flightRef, setDraftMarkdown, setIsDirty, setAutosaveStatus,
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
        const nextAckVersion = Math.max(flightRef.current.state.latestAckVersion, event.mergedVersion);
        flightRef.current.state.latestAckVersion = nextAckVersion;
        if (lastAckedServerVersionRef) {
          lastAckedServerVersionRef.current = { docId: documentId, version: nextAckVersion };
        }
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
      [cancelDebouncedAutosave, docRef, documentId, editorRef, flightRef, lastAckedServerVersionRef, lastCleanServerBodyRef, lastCleanServerMarkdownRef, latestDraftRef, queryClient, setAutosaveStatus, setDraftMarkdown, setIsDirty],
    ),
  );

  const handleSaveForLeave = useCallback(async (): Promise<boolean> => {
    if (!doc || !documentId || isReadOnly) return true;
    const serverContentChanged =
      lastCleanServerMarkdownRef.current === null ||
      doc.contentMarkdown !== lastCleanServerMarkdownRef.current;
    if (
      conflictRef.current ||
      (flightRef.current.state.latestAckVersion > 0 &&
        doc.version > flightRef.current.state.latestAckVersion &&
        serverContentChanged)
    ) {
      return false;
    }
    cancelDebouncedAutosave();
    const markdown = editorRef.current?.flushMarkdown() ?? latestDraftRef.current;
    latestDraftRef.current = markdown;
    const expectedVersion = !serverContentChanged
      ? Math.max(flightRef.current.state.latestAckVersion, doc.version)
      : (flightRef.current.state.latestAckVersion || doc.version);
    return enqueueSingleFlightSave({
      targetDocId: documentId,
      markdown,
      expectedVersion,
      ...(lastCleanServerMarkdownRef.current !== null
        ? { baseCleanMarkdown: lastCleanServerMarkdownRef.current }
        : {}),
      silent: true,
    });
  }, [cancelDebouncedAutosave, conflictRef, doc, documentId, editorRef, enqueueSingleFlightSave, flightRef, isReadOnly, lastCleanServerMarkdownRef, latestDraftRef]);

  const handleDiscardForLeave = useCallback((): void => {
    cancelDebouncedAutosave();
    flightRef.current.state.pendingMarkdown = null;
    latestDraftRef.current = canonicalEditorBody;
    setDraftMarkdown(canonicalEditorBody);
    setIsDirty(false);
    setAutosaveStatus("idle");
  }, [cancelDebouncedAutosave, canonicalEditorBody, flightRef, latestDraftRef, setAutosaveStatus, setDraftMarkdown, setIsDirty]);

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
  lastAckedServerVersionRef,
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
  readonly lastAckedServerVersionRef?:
    | React.MutableRefObject<{ readonly docId: DocumentId; readonly version: number } | null>
    | undefined;
  readonly onSaveAckRef?: React.MutableRefObject<((updated: DocumentRecord) => void) | null> | undefined;
}) {
  const docRef = useRef(doc);
  const isDirtyRef = useRef(isDirty);
  const conflictRef = useRef(conflict);
  const saveMutateAsyncRef = useRef(triggerSaveDocumentAsync);
  const lastSeenSaveDataRef = useRef<DocumentRecord | undefined>(saveMutationData);
  const flightRef = useRef<AutosaveFlightController>({
    docId: documentId,
    state: { inFlight: false, pendingMarkdown: null, latestAckVersion: doc && doc.id === documentId ? doc.version : 0 },
    pendingSilent: true,
    activePromise: null,
    disposed: false,
  });

  useLayoutEffect(() => {
    docRef.current = doc;
    isDirtyRef.current = isDirty;
    conflictRef.current = conflict;
    saveMutateAsyncRef.current = triggerSaveDocumentAsync;
  }, [conflict, doc, isDirty, triggerSaveDocumentAsync]);

  useLayoutEffect(() => {
    if (!onSaveAckRef) return;
    onSaveAckRef.current = (updated) => {
      if (flightRef.current.docId !== updated.id || isQueuedDocumentSaveResult(updated)) return;
      const nextAckVersion = Math.max(flightRef.current.state.latestAckVersion, updated.version);
      flightRef.current.state.latestAckVersion = nextAckVersion;
      if (lastAckedServerVersionRef) {
        lastAckedServerVersionRef.current = { docId: updated.id, version: nextAckVersion };
      }
      lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(updated.contentMarkdown, updated.title);
      lastCleanServerMarkdownRef.current = updated.contentMarkdown;
    };
  }, [lastAckedServerVersionRef, lastCleanServerBodyRef, lastCleanServerMarkdownRef, onSaveAckRef]);

  useLayoutEffect(() => {
    if (saveMutationData && saveMutationData !== lastSeenSaveDataRef.current && saveMutationData.id === documentId && flightRef.current.docId === documentId) {
      lastSeenSaveDataRef.current = saveMutationData;
      if (!isQueuedDocumentSaveResult(saveMutationData)) {
        const nextAckVersion = Math.max(flightRef.current.state.latestAckVersion, saveMutationData.version);
        flightRef.current.state.latestAckVersion = nextAckVersion;
        if (lastAckedServerVersionRef) {
          lastAckedServerVersionRef.current = { docId: saveMutationData.id, version: nextAckVersion };
        }
        lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(saveMutationData.contentMarkdown, saveMutationData.title);
        lastCleanServerMarkdownRef.current = saveMutationData.contentMarkdown;
      }
    }
  }, [documentId, lastAckedServerVersionRef, lastCleanServerBodyRef, lastCleanServerMarkdownRef, saveMutationData]);

  return { docRef, isDirtyRef, conflictRef, saveMutateAsyncRef, lastSeenSaveDataRef, flightRef };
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
  const { lastAckedServerVersionRef } = options;
  const { mutateAsync: triggerSaveDocumentAsync, data: saveMutationData } = saveMutation;
  const { docRef, isDirtyRef, conflictRef, saveMutateAsyncRef, lastSeenSaveDataRef, flightRef } = useSyncedAutosaveFlightRefs({
    documentId, doc, isDirty, conflict, triggerSaveDocumentAsync, saveMutationData, lastCleanServerBodyRef, lastCleanServerMarkdownRef, lastAckedServerVersionRef, onSaveAckRef,
  });

  const enqueueSingleFlightSave = useCallback(
    (payload: SavePayload): Promise<boolean> => {
      const flight = flightRef.current;
      if (flight.disposed || payload.targetDocId !== flight.docId) return Promise.resolve(false);
      const currentConflict = conflictRef.current;
      const isConflictKeepMine =
        Boolean(currentConflict) &&
        payload.silent === false &&
        currentConflict?.serverDoc?.version === payload.expectedVersion;
      if (currentConflict && !isConflictKeepMine) return Promise.resolve(false);
      if (payload.expectedVersion > flight.state.latestAckVersion && (flight.state.latestAckVersion === 0 || isConflictKeepMine)) {
        flight.state.latestAckVersion = payload.expectedVersion;
      }
      if (flight.state.inFlight) {
        flight.state.pendingMarkdown = payload.markdown;
        if (payload.silent === false) flight.pendingSilent = false;
        setAutosaveStatus("saving");
        return flight.activePromise ?? Promise.resolve(true);
      }
      flight.state.inFlight = true;
      flight.state.pendingMarkdown = null;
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
      const promise = runSingleFlightSaveLoop({
        flight, payload: effectivePayload, saveMutateAsyncRef, docRef, isDirtyRef, conflictRef,
        lastCleanServerBodyRef, lastCleanServerMarkdownRef, setAutosaveStatus, setConflict,
      });
      flight.activePromise = promise;
      return promise;
    },
    [conflictRef, docRef, flightRef, isDirtyRef, lastCleanServerBodyRef, lastCleanServerMarkdownRef, saveMutateAsyncRef, setAutosaveStatus, setConflict],
  );

  const runDebouncedAutosave = useCallback(
    (payload: Omit<SavePayload, "silent">) => void enqueueSingleFlightSave({ ...payload, silent: true }),
    [enqueueSingleFlightSave],
  );
  const debouncedAutosave = useDebounceCallback(runDebouncedAutosave, autosaveDebounceMs);
  const cancelDebouncedAutosave = useCallback(() => debouncedAutosave.cancel(), [debouncedAutosave]);

  useAutosaveVersionAndScheduleEffects({
    documentId, doc, editing, draftMarkdown, canonicalEditorBody, isDirty, hasConflict: Boolean(conflict),
    saveMutationData, flightRef, lastSeenSaveDataRef, isDirtyRef, conflictRef, latestDraftRef,
    lastCleanServerBodyRef, lastCleanServerMarkdownRef, lastAckedServerVersionRef, setConflict, setAutosaveStatus, debouncedAutosave,
  });
  useAutosaveRebaseAndLeaveBlocker({
    documentId, doc, docRef, isReadOnly, isDirty, canonicalEditorBody, editorRef, latestDraftRef,
    lastCleanServerBodyRef, lastCleanServerMarkdownRef, lastAckedServerVersionRef, conflictRef, flightRef, setDraftMarkdown, setIsDirty, setAutosaveStatus, cancelDebouncedAutosave, enqueueSingleFlightSave,
  });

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

  return { handleImmediateSave, cancelDebouncedAutosave };
}
