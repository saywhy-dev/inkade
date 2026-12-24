import type {
  DocumentRecord,
  EntityCommentId,
  EntityCommentRecord,
  OutlineNodeId,
  UpdateViewerContextInput,
} from "@inkade/core";
import { useInkadeClient } from "@inkade/sdk/react";
import { useCallback, useEffect, useRef } from "react";
import { useDebounceCallback } from "usehooks-ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import {
  DOCUMENT_AUTOSAVE_STATUSES,
  DOCUMENT_KINDS,
  ignoreExpectedError,
  type DocumentAutosaveStatus,
  VIEWER_CONTEXT_VIEW_MODES,
} from "@inkade/core";
import { EMBED_SAVE_STATES, type EmbedSaveState } from "@inkade/core/pure";

function resolveReportedSaveState(
  isReadOnly: boolean,
  isDirty: boolean,
  autosaveStatus: DocumentAutosaveStatus,
): Exclude<EmbedSaveState, "reconnecting"> {
  if (isReadOnly) return EMBED_SAVE_STATES.byKey.Readonly;
  if (autosaveStatus === DOCUMENT_AUTOSAVE_STATUSES.byKey.Saving) return EMBED_SAVE_STATES.byKey.Saving;
  if (isDirty || autosaveStatus === DOCUMENT_AUTOSAVE_STATUSES.byKey.Unsaved) return EMBED_SAVE_STATES.byKey.Unsaved;
  return EMBED_SAVE_STATES.byKey.Saved;
}

function resolveViewerMode(
  doc: DocumentRecord,
  showAgentDiff: boolean,
  editing: boolean,
): UpdateViewerContextInput["viewMode"] {
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline) return VIEWER_CONTEXT_VIEW_MODES.byKey.Outline;
  if (showAgentDiff) return VIEWER_CONTEXT_VIEW_MODES.byKey.Diff;
  return editing ? "editor" : "reader";
}

export function useDocumentViewerTelemetry({
  doc,
  editing,
  isReadOnly,
  isDirty,
  autosaveStatus,
  activeHeadingSlug,
  highlightedNodeId,
  activeCommentId,
  activeComments,
  shareViewerContext,
  selectedReaderQuote,
  showAgentDiff,
}: {
  readonly doc: DocumentRecord | null;
  readonly editing: boolean;
  readonly isReadOnly: boolean;
  readonly isDirty: boolean;
  readonly autosaveStatus: DocumentAutosaveStatus;
  readonly activeHeadingSlug: string | null;
  readonly highlightedNodeId: OutlineNodeId | null;
  readonly activeCommentId: EntityCommentId | null;
  readonly activeComments: readonly EntityCommentRecord[];
  readonly shareViewerContext: boolean;
  readonly selectedReaderQuote: string | null;
  readonly showAgentDiff: boolean;
}): void {
  const client = useInkadeClient();

  useEffect(() => {
    const state = resolveReportedSaveState(isReadOnly, isDirty, autosaveStatus);
    useWorkspaceShellStore.getState().setReportedSaveState({
      state,
      leaveLosesWork: !isReadOnly && (isDirty || state === EMBED_SAVE_STATES.byKey.Saving || state === EMBED_SAVE_STATES.byKey.Unsaved),
    });
  }, [autosaveStatus, isDirty, isReadOnly]);

  useEffect(() => {
    if (!doc) return;
    useWorkspaceShellStore.getState().setReportedPlace({
      documentId: doc.id,
      ...(activeHeadingSlug ? { headingSlug: activeHeadingSlug } : {}),
      ...(highlightedNodeId ? { nodeId: highlightedNodeId } : {}),
      ...(activeCommentId ? { commentId: activeCommentId } : {}),
    });
  }, [activeCommentId, activeHeadingSlug, doc, highlightedNodeId]);

  const viewerContextWasSharedRef = useRef(false);
  const dispatchViewerContext = useCallback(
    (payload: UpdateViewerContextInput) => {
      void client.documents.updateViewerContext(payload).catch((err: unknown) => {
        ignoreExpectedError(err, "optimistic_secondary");
      });
    },
    [client.documents],
  );
  const sendViewerContext = useDebounceCallback(dispatchViewerContext, 500);

  useEffect(() => {
    if (!shareViewerContext || !doc) {
      sendViewerContext.cancel();
      if (viewerContextWasSharedRef.current) {
        viewerContextWasSharedRef.current = false;
        void client.documents.updateViewerContext({ documentId: null, viewMode: VIEWER_CONTEXT_VIEW_MODES.byKey.Reader }).catch((err: unknown) => {
          ignoreExpectedError(err, "optimistic_secondary");
        });
      }
      return;
    }

    viewerContextWasSharedRef.current = true;
    const activeComment = activeCommentId ? (activeComments.find((c) => c.id === activeCommentId) ?? null) : null;
    const payload: UpdateViewerContextInput = {
      documentId: doc.id,
      viewMode: resolveViewerMode(doc, showAgentDiff, editing),
      headingSlug: activeHeadingSlug ?? null,
      activeNodeId: highlightedNodeId ?? null,
      selectedQuote: selectedReaderQuote ?? activeComment?.anchor?.quote ?? null,
      selectedCommentId: activeCommentId ?? null,
    };
    sendViewerContext(payload);

    const keepAliveTimer = window.setInterval(() => {
      void client.documents.updateViewerContext(payload).catch((err: unknown) => {
        ignoreExpectedError(err, "optimistic_secondary");
      });
    }, 15_000);
    return () => window.clearInterval(keepAliveTimer);
  }, [activeComments, activeCommentId, activeHeadingSlug, client.documents, doc, editing, highlightedNodeId, selectedReaderQuote, sendViewerContext, shareViewerContext, showAgentDiff]);

  useEffect(() => {
    return () => {
      sendViewerContext.cancel();
      if (viewerContextWasSharedRef.current) {
        viewerContextWasSharedRef.current = false;
        void client.documents.updateViewerContext({ documentId: null, viewMode: VIEWER_CONTEXT_VIEW_MODES.byKey.Reader }).catch((err: unknown) => {
          ignoreExpectedError(err, "optimistic_secondary");
        });
      }
    };
  }, [client.documents, sendViewerContext]);
}
