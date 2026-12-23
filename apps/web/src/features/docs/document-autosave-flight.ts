import {
  stripLeadingDuplicateTitle,
  type DocumentAutosaveStatus,
  type DocumentId,
  type DocumentRecord,
} from "@inkade/core";
import { SingleFlightSaveQueue } from "@inkade/client-runtime";
import type React from "react";
import type {
  DocumentConflictState,
  useDocumentDetailMutations,
} from "./useDocumentDetailMutations.ts";
import { isQueuedDocumentSaveResult } from "./useDocumentSaveAndOutlineMutations.ts";

export interface AutosaveFlightState {
  readonly inFlight: boolean;
  readonly hasPending: boolean;
  readonly latestAckVersion: number;
}

export interface SavePayload {
  readonly targetDocId: DocumentId;
  readonly markdown: string;
  readonly expectedVersion: number;
  /** When true, preserve `expectedVersion` verbatim (e.g. emergency draft replay conflict guard) instead of advancing to `latestAckVersion`. */
  readonly strictExpectedVersion?: boolean | undefined;
  readonly baseCleanMarkdown?: string | undefined;
  readonly resolveConflictToken?: string | undefined;
  readonly resolveConflictVersion?: number | undefined;
  readonly silent?: boolean;
}

export interface AutosaveFlightController {
  docId: DocumentId | undefined;
  latestAckVersion: number;
  readonly queue: SingleFlightSaveQueue<SavePayload, DocumentRecord, DocumentId>;
}

export interface CreateAutosaveFlightDeps {
  readonly initialDocId: DocumentId | undefined;
  readonly initialAckVersion: number;
  readonly saveMutateAsyncRef: React.MutableRefObject<
    ReturnType<typeof useDocumentDetailMutations>["saveMutation"]["mutateAsync"]
  >;
  readonly docRef: React.MutableRefObject<DocumentRecord | null>;
  readonly isDirtyRef: React.MutableRefObject<boolean>;
  readonly conflictRef: React.MutableRefObject<DocumentConflictState | null>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastCleanServerMarkdownRef: React.MutableRefObject<string | null>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
}

function mergePendingSavePayload(existing: SavePayload, incoming: SavePayload): SavePayload {
  const preserveStrictVersion =
    existing.strictExpectedVersion === true &&
    incoming.strictExpectedVersion !== false &&
    incoming.resolveConflictToken === undefined;
  const strictExpectedVersion =
    incoming.strictExpectedVersion ?? (preserveStrictVersion ? true : undefined);
  const expectedVersion =
    preserveStrictVersion && incoming.strictExpectedVersion !== true
      ? existing.expectedVersion
      : incoming.expectedVersion;
  const baseCleanMarkdown =
    preserveStrictVersion && incoming.strictExpectedVersion !== true
      ? (existing.baseCleanMarkdown ?? incoming.baseCleanMarkdown)
      : (incoming.baseCleanMarkdown ?? existing.baseCleanMarkdown);
  const silent = existing.silent !== false && incoming.silent !== false;
  return {
    targetDocId: incoming.targetDocId,
    markdown: incoming.markdown,
    expectedVersion,
    ...(strictExpectedVersion !== undefined ? { strictExpectedVersion } : {}),
    ...(baseCleanMarkdown !== undefined ? { baseCleanMarkdown } : {}),
    ...(incoming.resolveConflictToken !== undefined
      ? { resolveConflictToken: incoming.resolveConflictToken }
      : {}),
    ...(incoming.resolveConflictVersion !== undefined
      ? { resolveConflictVersion: incoming.resolveConflictVersion }
      : {}),
    silent,
  };
}

function buildSaveRequest(
  payload: SavePayload,
  latestAckVersion: number,
  lastCleanServerMarkdown: string | null,
): SavePayload {
  const useStrict = payload.strictExpectedVersion === true;
  const baseCleanMarkdown = useStrict
    ? (payload.baseCleanMarkdown ?? lastCleanServerMarkdown ?? undefined)
    : (lastCleanServerMarkdown ?? payload.baseCleanMarkdown);
  const expectedVersion = useStrict ? payload.expectedVersion : latestAckVersion;
  return {
    targetDocId: payload.targetDocId,
    markdown: payload.markdown,
    expectedVersion,
    ...(useStrict ? { strictExpectedVersion: true } : {}),
    ...(baseCleanMarkdown !== undefined ? { baseCleanMarkdown } : {}),
    ...(payload.resolveConflictToken !== undefined
      ? { resolveConflictToken: payload.resolveConflictToken }
      : {}),
    ...(payload.resolveConflictVersion !== undefined
      ? { resolveConflictVersion: payload.resolveConflictVersion }
      : {}),
    silent: payload.silent ?? true,
  };
}

export function getAutosaveFlightState(controller: AutosaveFlightController): AutosaveFlightState {
  const queueState = controller.queue.getState();
  return {
    inFlight: queueState.inFlight,
    hasPending: queueState.hasPending,
    latestAckVersion: controller.latestAckVersion,
  };
}

export function createAutosaveFlightController(
  deps: CreateAutosaveFlightDeps,
): AutosaveFlightController {
  const controller: AutosaveFlightController = {
    docId: deps.initialDocId,
    latestAckVersion: deps.initialAckVersion,
    queue: new SingleFlightSaveQueue<SavePayload, DocumentRecord, DocumentId>({
      initialKey: deps.initialDocId ?? null,
      mergePending: mergePendingSavePayload,
      isEquivalent: (current, pending) => current.markdown === pending.markdown,
      onStart: (_payload, key) => {
        if (key === null || key !== controller.docId) return;
        deps.setAutosaveStatus("saving");
      },
      execute: (payload) =>
        deps.saveMutateAsyncRef.current(
          buildSaveRequest(
            payload,
            controller.latestAckVersion,
            deps.lastCleanServerMarkdownRef.current,
          ),
        ),
      onSuccess: (updated, _payload, key) => {
        if (key === null || key !== controller.docId || isQueuedDocumentSaveResult(updated)) return;
        controller.latestAckVersion = Math.max(controller.latestAckVersion, updated.version);
        deps.lastCleanServerBodyRef.current = stripLeadingDuplicateTitle(
          updated.contentMarkdown,
          updated.title,
        );
        deps.lastCleanServerMarkdownRef.current = updated.contentMarkdown;
      },
      onError: (_error, _payload, key) => {
        if (key === null || key !== controller.docId) return;
        // A deterministic 4xx/network failure never advances `latestAckVersion`, so `onSettled`
        // cannot clear "saving". Surface the failure as "unsaved" and keep the draft dirty.
        deps.setAutosaveStatus("unsaved");
      },
      onSettled: (key) => {
        if (key === null || key !== controller.docId) return;
        const currentDoc = deps.docRef.current;
        if (!currentDoc || currentDoc.id !== key || currentDoc.version <= controller.latestAckVersion) {
          return;
        }
        const serverContentChanged =
          deps.lastCleanServerMarkdownRef.current === null ||
          currentDoc.contentMarkdown !== deps.lastCleanServerMarkdownRef.current;
        if (!serverContentChanged) {
          controller.latestAckVersion = currentDoc.version;
        } else if (deps.isDirtyRef.current && !deps.conflictRef.current) {
          deps.setConflict({ serverDoc: currentDoc });
          deps.setAutosaveStatus("unsaved");
        }
      },
    }),
  };
  return controller;
}
