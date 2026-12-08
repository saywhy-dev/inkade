import type {
  DocumentHighlight,
  DocumentRecord,
  HighlightId,
  OutlineNodeId,
  UpdateViewerContextInput,
} from "@inkade/core";
import { useInkadeClient } from "@inkade/sdk/react";
import { useCallback, useEffect, useRef } from "react";
import { useDebounceCallback } from "usehooks-ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";

function resolveReportedSaveState(
  isReadOnly: boolean,
  isDirty: boolean,
  autosaveStatus: "idle" | "saving" | "saved" | "unsaved",
): "readonly" | "saving" | "unsaved" | "saved" {
  if (isReadOnly) return "readonly";
  if (autosaveStatus === "saving") return "saving";
  if (isDirty || autosaveStatus === "unsaved") return "unsaved";
  return "saved";
}

function resolveViewerMode(
  doc: DocumentRecord,
  showAgentDiff: boolean,
  editing: boolean,
): UpdateViewerContextInput["viewMode"] {
  if (doc.kind === "outline") return "outline";
  if (showAgentDiff) return "diff";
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
  activeHighlightId,
  activeHighlights,
  shareViewerContext,
  selectedReaderQuote,
  showAgentDiff,
}: {
  readonly doc: DocumentRecord | null;
  readonly editing: boolean;
  readonly isReadOnly: boolean;
  readonly isDirty: boolean;
  readonly autosaveStatus: "idle" | "saving" | "saved" | "unsaved";
  readonly activeHeadingSlug: string | null;
  readonly highlightedNodeId: OutlineNodeId | null;
  readonly activeHighlightId: HighlightId | null;
  readonly activeHighlights: readonly DocumentHighlight[];
  readonly shareViewerContext: boolean;
  readonly selectedReaderQuote: string | null;
  readonly showAgentDiff: boolean;
}): void {
  const client = useInkadeClient();

  useEffect(() => {
    const state = resolveReportedSaveState(isReadOnly, isDirty, autosaveStatus);
    useWorkspaceShellStore.getState().setReportedSaveState({
      state,
      leaveLosesWork: !isReadOnly && (isDirty || state === "saving" || state === "unsaved"),
    });
  }, [autosaveStatus, isDirty, isReadOnly]);

  useEffect(() => {
    if (!doc) return;
    useWorkspaceShellStore.getState().setReportedPlace({
      documentId: doc.id,
      ...(activeHeadingSlug ? { headingSlug: activeHeadingSlug } : {}),
      ...(highlightedNodeId ? { nodeId: highlightedNodeId } : {}),
      ...(activeHighlightId ? { highlightId: activeHighlightId } : {}),
    });
  }, [activeHeadingSlug, activeHighlightId, doc, highlightedNodeId]);

  const viewerContextWasSharedRef = useRef(false);
  const dispatchViewerContext = useCallback(
    (payload: UpdateViewerContextInput) => {
      void client.documents.updateViewerContext(payload).catch(() => undefined);
    },
    [client.documents],
  );
  const sendViewerContext = useDebounceCallback(dispatchViewerContext, 500);

  useEffect(() => {
    if (!shareViewerContext || !doc) {
      sendViewerContext.cancel();
      if (viewerContextWasSharedRef.current) {
        viewerContextWasSharedRef.current = false;
        void client.documents.updateViewerContext({ documentId: null, viewMode: "reader" }).catch(() => undefined);
      }
      return;
    }

    viewerContextWasSharedRef.current = true;
    const activeHl = activeHighlightId ? (activeHighlights.find((h) => h.id === activeHighlightId) ?? null) : null;
    const payload: UpdateViewerContextInput = {
      documentId: doc.id,
      viewMode: resolveViewerMode(doc, showAgentDiff, editing),
      headingSlug: activeHeadingSlug ?? null,
      activeNodeId: highlightedNodeId ?? null,
      selectedQuote: selectedReaderQuote ?? activeHl?.quote ?? null,
      selectedHighlightId: activeHighlightId ?? null,
    };
    sendViewerContext(payload);

    const keepAliveTimer = window.setInterval(() => {
      void client.documents.updateViewerContext(payload).catch(() => undefined);
    }, 15_000);
    return () => window.clearInterval(keepAliveTimer);
  }, [activeHeadingSlug, activeHighlightId, activeHighlights, client.documents, doc, editing, highlightedNodeId, selectedReaderQuote, sendViewerContext, shareViewerContext, showAgentDiff]);

  useEffect(() => {
    return () => {
      sendViewerContext.cancel();
      if (viewerContextWasSharedRef.current) {
        viewerContextWasSharedRef.current = false;
        void client.documents.updateViewerContext({ documentId: null, viewMode: "reader" }).catch(() => undefined);
      }
    };
  }, [client.documents, sendViewerContext]);
}
