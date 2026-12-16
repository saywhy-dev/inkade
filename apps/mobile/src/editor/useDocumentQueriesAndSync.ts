import { asDocumentId, resolveDocumentDisplayTitle, type DocumentId, type DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInfiniteInkadeDocuments,
  useInkadeBacklinks,
  useInkadeDocument,
  useInkadeEntityComments,
  useInkadeOutlineNodes,
  useInkadeRelatedDocuments,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useRegisterActiveEditorRebase,
  useSyncEngineState,
} from "@inkade/sdk/react";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useWorkspaceDocumentPool } from "../lib/useWorkspaceDocumentPool.ts";
import { useOptionalMobileObjectReplicaController } from "../providers/index.ts";
import { createMobileEditorRebaseHandler } from "./crash-drafts.ts";
import { countDocumentChecklistTasks } from "./document-inspector-helpers.ts";
import { extractDocumentQuickSummary } from "./editor-canvas-mappers.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";

const RELATED_DOCS_FETCH_LIMIT = 8;

export interface UseDocumentQueriesAndSyncParams {
  readonly documentId: DocumentId | undefined;
  readonly isConnected: boolean;
  readonly isOnline: boolean;
  readonly canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>;
  readonly latestDraftMarkdownRef: React.RefObject<string | null>;
  readonly onRebaseApplied: (event: ActiveEditorRebaseEvent) => void;
}

function useDerivedDocumentMetadata(
  document: DocumentRecord | undefined,
  outlineNodes: ReturnType<typeof useInkadeOutlineNodes>["data"],
) {
  const { t } = useInkadeTranslation();

  const taskCounts = useMemo(
    () =>
      document
        ? countDocumentChecklistTasks({
            kind: document.kind,
            contentMarkdown: document.contentMarkdown,
            outlineNodes,
          })
        : { completed: 0, total: 0, remaining: 0, progress: 0 },
    [document, outlineNodes],
  );

  const displayTitle = useMemo(
    () =>
      document
        ? resolveDocumentDisplayTitle(document, t("common.untitled"))
        : t("common.untitled"),
    [document, t],
  );

  const quickSummary = useMemo(
    () => (document ? extractDocumentQuickSummary(document) : null),
    [document],
  );

  return { taskCounts, displayTitle, quickSummary };
}

/**
 * Fetches all document detail queries using paginated `useInfiniteInkadeDocuments` (zero 300-doc
 * truncation) and registers the active mobile editor's non-destructive `SyncEngine` rebase handler.
 */
export function useDocumentQueriesAndSync({
  documentId,
  isConnected,
  isOnline,
  canvasRef,
  latestDraftMarkdownRef,
  onRebaseApplied,
}: UseDocumentQueriesAndSyncParams) {
  const queryClient = useQueryClient();
  const replicaController = useOptionalMobileObjectReplicaController();
  const subscribeReplica = useCallback(
    (listener: () => void) => (replicaController ? replicaController.subscribe(listener) : () => undefined),
    [replicaController],
  );
  const getReplicaSnapshot = useCallback(
    () => replicaController?.getSnapshot() ?? null,
    [replicaController],
  );
  const replicaSnapshot = useSyncExternalStore(
    subscribeReplica,
    getReplicaSnapshot,
    getReplicaSnapshot,
  );
  const mappedDocId =
    documentId && replicaSnapshot
      ? (replicaController?.resolveEntityId("document", documentId) ??
        replicaSnapshot.canonicalRedirects[`document:${documentId}`] ??
        documentId)
      : documentId;
  const resolvedDocumentId = mappedDocId ? asDocumentId(mappedDocId) : undefined;

  const docQuery = useInkadeDocument(resolvedDocumentId, {
    enabled: isConnected && Boolean(resolvedDocumentId),
  });
  const document = docQuery.data;

  const outlineQuery = useInkadeOutlineNodes(resolvedDocumentId, {
    enabled: isConnected && Boolean(resolvedDocumentId) && document?.kind === "outline",
  });
  const commentsQuery = useInkadeEntityComments(
    resolvedDocumentId ? { targetType: "document", targetId: resolvedDocumentId } : {},
    { enabled: isConnected && Boolean(resolvedDocumentId) },
  );
  const backlinksQuery = useInkadeBacklinks(resolvedDocumentId, {
    enabled: isConnected && isOnline && Boolean(resolvedDocumentId),
  });
  const relatedQuery = useInkadeRelatedDocuments(resolvedDocumentId, RELATED_DOCS_FETCH_LIMIT, {
    enabled: isConnected && isOnline && Boolean(resolvedDocumentId),
  });
  const bindingsQuery = useInkadeThreadBindings(
    resolvedDocumentId ? { targetType: "document", targetId: resolvedDocumentId } : {},
    {
      enabled: isConnected && isOnline && Boolean(resolvedDocumentId),
    },
  );
  const workspaceDocsQuery = useInfiniteInkadeDocuments({}, { enabled: isConnected });
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const syncState = useSyncEngineState();

  const comments = useMemo(() => commentsQuery.data ?? [], [commentsQuery.data]);
  const backlinks = useMemo(() => backlinksQuery.data ?? [], [backlinksQuery.data]);
  const relatedDocs = useMemo(
    () => (relatedQuery.data ?? []).slice(0, RELATED_DOCS_FETCH_LIMIT),
    [relatedQuery.data],
  );
  const outlineNodes = document?.kind === "outline" ? outlineQuery.data : undefined;
  const bindings = useMemo(() => bindingsQuery.data ?? [], [bindingsQuery.data]);
  const workspaceDocs = useWorkspaceDocumentPool(workspaceDocsQuery.documents);
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);

  const { taskCounts, displayTitle, quickSummary } = useDerivedDocumentMetadata(
    document,
    outlineNodes,
  );

  const snapshotRef = useRef({ document, outlineNodes, comments, bindings });
  useLayoutEffect(() => {
    snapshotRef.current = { document, outlineNodes, comments, bindings };
  }, [bindings, comments, document, outlineNodes]);

  const rebaseHandler = useCallback(
    (event: ActiveEditorRebaseEvent) =>
      createMobileEditorRebaseHandler({
        documentId: resolvedDocumentId,
        getActiveMarkdown: () =>
          latestDraftMarkdownRef.current ?? snapshotRef.current.document?.contentMarkdown ?? "",
        getDocument: () => snapshotRef.current.document,
        getOutlineNodes: () => snapshotRef.current.outlineNodes,
        getComments: () => snapshotRef.current.comments,
        getBindings: () => snapshotRef.current.bindings,
        sendCanvasMessage: (msg) => canvasRef.current?.sendMessage(msg),
        updateDocumentCache: (docId, mergedMarkdown, mergedVersion) =>
          queryClient.setQueryData<DocumentRecord | undefined>(
            inkadeQueryKeys.document(docId),
            (prev) =>
              prev
                ? {
                    ...prev,
                    contentMarkdown: mergedMarkdown,
                    version: Math.max(prev.version, mergedVersion),
                  }
                : prev,
          ),
        onApplied: onRebaseApplied,
      })(event),
    [canvasRef, latestDraftMarkdownRef, onRebaseApplied, queryClient, resolvedDocumentId],
  );

  useRegisterActiveEditorRebase(resolvedDocumentId, resolvedDocumentId ? rebaseHandler : null);

  return {
    docQuery,
    outlineQuery,
    document,
    outlineNodes,
    taskCounts,
    comments,
    backlinks,
    relatedDocs,
    bindings,
    workspaceDocs,
    spaces,
    displayTitle,
    quickSummary,
    syncState,
  };
}
