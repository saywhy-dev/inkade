import {
  stripLeadingDuplicateTitle,
  type DocumentId,
  type DocumentRecord,
  type DocumentAutosaveStatus,
} from "@inkade/core";
import type React from "react";
import type {
  DocumentConflictState,
  useDocumentDetailMutations,
} from "./useDocumentDetailMutations.ts";
import { isQueuedDocumentSaveResult } from "./useDocumentSaveAndOutlineMutations.ts";

export interface AutosaveFlightState {
  inFlight: boolean;
  pendingMarkdown: string | null;
  latestAckVersion: number;
}

export interface AutosaveFlightController {
  docId: DocumentId | undefined;
  state: AutosaveFlightState;
  pendingSilent: boolean;
  activePromise: Promise<boolean> | null;
  disposed: boolean;
}

export interface SavePayload {
  readonly targetDocId: DocumentId;
  readonly markdown: string;
  readonly expectedVersion: number;
  readonly baseCleanMarkdown?: string | undefined;
  readonly resolveConflictToken?: string | undefined;
  readonly resolveConflictVersion?: number | undefined;
  readonly silent?: boolean;
}

export async function runSingleFlightSaveLoop(args: {
  readonly flight: AutosaveFlightController;
  readonly payload: SavePayload;
  readonly saveMutateAsyncRef: React.MutableRefObject<
    ReturnType<typeof useDocumentDetailMutations>["saveMutation"]["mutateAsync"]
  >;
  readonly docRef: React.MutableRefObject<DocumentRecord | null>;
  readonly isDirtyRef: React.MutableRefObject<boolean>;
  readonly conflictRef: React.MutableRefObject<DocumentConflictState | null>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastCleanServerMarkdownRef: React.MutableRefObject<string | null>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<DocumentAutosaveStatus>
  >;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
}): Promise<boolean> {
  const {
    flight, payload, saveMutateAsyncRef, docRef, isDirtyRef, conflictRef,
    lastCleanServerBodyRef, lastCleanServerMarkdownRef, setAutosaveStatus, setConflict,
  } = args;
  let currentMarkdown = payload.markdown;
  let currentSilent = payload.silent ?? true;
  let currentResolveConflictToken = payload.resolveConflictToken;
  let currentResolveConflictVersion = payload.resolveConflictVersion;
  try {
    while (true) {
      if (flight.disposed || payload.targetDocId !== flight.docId) return false;
      setAutosaveStatus("saving");
      const updated = await saveMutateAsyncRef.current({
        targetDocId: payload.targetDocId,
        markdown: currentMarkdown,
        expectedVersion: flight.state.latestAckVersion,
        ...(lastCleanServerMarkdownRef.current !== null
          ? { baseCleanMarkdown: lastCleanServerMarkdownRef.current }
          : payload.baseCleanMarkdown !== undefined
            ? { baseCleanMarkdown: payload.baseCleanMarkdown }
            : {}),
        ...(currentResolveConflictToken !== undefined
          ? { resolveConflictToken: currentResolveConflictToken }
          : {}),
        ...(currentResolveConflictVersion !== undefined
          ? { resolveConflictVersion: currentResolveConflictVersion }
          : {}),
        silent: currentSilent,
      });
      if (!isQueuedDocumentSaveResult(updated)) {
        flight.state.latestAckVersion = Math.max(flight.state.latestAckVersion, updated.version);
        lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(updated.contentMarkdown, updated.title);
        lastCleanServerMarkdownRef.current = updated.contentMarkdown;
      }
      if (flight.disposed || payload.targetDocId !== flight.docId) return false;
      if (flight.state.pendingMarkdown !== null && flight.state.pendingMarkdown !== currentMarkdown) {
        currentMarkdown = flight.state.pendingMarkdown;
        currentSilent = flight.pendingSilent;
        currentResolveConflictToken = undefined;
        currentResolveConflictVersion = undefined;
        flight.state.pendingMarkdown = null;
        flight.pendingSilent = true;
        continue;
      }
      flight.state.pendingMarkdown = null;
      flight.pendingSilent = true;
      return true;
    }
  } catch (error) {
    // A deterministic 4xx/network failure never advances `latestAckVersion`, so the `finally`
    // convergence below cannot clear "saving". Surface the failed save as "unsaved" here and
    // keep the draft dirty; otherwise the status machine is stuck forever.
    flight.state.pendingMarkdown = null;
    flight.pendingSilent = true;
    if (!flight.disposed && flight.docId === payload.targetDocId) {
      setAutosaveStatus("unsaved");
    }
    void error;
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
        currentDoc.version > flight.state.latestAckVersion
      ) {
        const serverContentChanged =
          lastCleanServerMarkdownRef.current === null ||
          currentDoc.contentMarkdown !== lastCleanServerMarkdownRef.current;
        if (!serverContentChanged) {
          flight.state.latestAckVersion = currentDoc.version;
        } else if (isDirtyRef.current && !conflictRef.current) {
          setConflict({ serverDoc: currentDoc });
          setAutosaveStatus("unsaved");
        }
      }
    }
  }
}
