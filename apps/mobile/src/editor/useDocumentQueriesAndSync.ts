import { asDocumentId, DOCUMENT_KINDS, resolveDocumentDisplayTitle, type DocumentId, type DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, isInkadeApiError } from "@inkade/sdk";
import {
  readReplicaOutlineNodes,
  useInfiniteInkadeDocuments,
  useInkadeBacklinks,
  useInkadeDocument,
  useInkadeEntityComments,
  useInkadeOutlineNodes,
  useInkadePreferences,
  useInkadeRelatedDocuments,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useOptionalSyncEngine,
  usePendingCreateEntity,
  useRegisterActiveEditorRebase,
  useSyncEngineState,
} from "@inkade/sdk/react";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useWorkspaceDocumentPool } from "../lib/useWorkspaceDocumentPool.ts";
import { useOptionalMobileObjectReplicaController } from "../providers/index.ts";
import { createMobileEditorRebaseHandler, resolveMobileCrashDraftOwnerKey } from "./crash-drafts.ts";
import { countDocumentChecklistTasks } from "./document-inspector-helpers.ts";
import { extractDocumentQuickSummary } from "./editor-canvas-mappers.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";

const RELATED_DOCS_FETCH_LIMIT = 8;

export interface UseDocumentQueriesAndSyncParams {
  readonly documentId: DocumentId | undefined;
  readonly isConnected: boolean;
  readonly isOnline: boolean;
  readonly relationsQueriesEnabled?: boolean | undefined;
  readonly workspaceDocsPoolEnabled?: boolean | undefined;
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
  relationsQueriesEnabled = false,
  workspaceDocsPoolEnabled = false,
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
  const isAccessDeniedError =
    !document &&
    isInkadeApiError(docQuery.error) &&
    (docQuery.error.status === 403 ||
      docQuery.error.status === 404 ||
      docQuery.error.code === "FORBIDDEN" ||
      docQuery.error.code === "NOT_FOUND");
  const syncCtx = useOptionalSyncEngine();
  const pendingCreate = usePendingCreateEntity(resolvedDocumentId);
  const secondaryQueriesEnabled =
    isConnected && Boolean(resolvedDocumentId) && !pendingCreate && !isAccessDeniedError;

  useEffect(() => {
    if (!pendingCreate || !resolvedDocumentId || document?.kind !== DOCUMENT_KINDS.byKey.Outline) return;
    const replicaStore = syncCtx?.replicaStore;
    if (!replicaStore) return;
    const queryKey = inkadeQueryKeys.outlineNodes(resolvedDocumentId);
    if (queryClient.getQueryData(queryKey) !== undefined) return;
    let active = true;
    void readReplicaOutlineNodes(replicaStore, resolvedDocumentId)
      .then((nodes) => {
        if (!active || nodes.length === 0) return;
        if (queryClient.getQueryData(queryKey) === undefined) {
          queryClient.setQueryData(queryKey, nodes);
        }
      })
      .catch((error) => {
        console.warn("[mobile-editor] failed to hydrate pending outline nodes from replica", error);
      });
    return () => {
      active = false;
    };
  }, [document?.kind, pendingCreate, queryClient, resolvedDocumentId, syncCtx?.replicaStore]);

  const outlineQuery = useInkadeOutlineNodes(resolvedDocumentId, {
    enabled: secondaryQueriesEnabled && document?.kind === DOCUMENT_KINDS.byKey.Outline,
  });
  const commentsQuery = useInkadeEntityComments(
    resolvedDocumentId ? { targetType: "document", targetId: resolvedDocumentId } : {},
    { enabled: secondaryQueriesEnabled },
  );
  const backlinksQuery = useInkadeBacklinks(resolvedDocumentId, {
    enabled: secondaryQueriesEnabled && relationsQueriesEnabled && isOnline,
  });
  const relatedQuery = useInkadeRelatedDocuments(resolvedDocumentId, RELATED_DOCS_FETCH_LIMIT, {
    enabled: secondaryQueriesEnabled && relationsQueriesEnabled && isOnline,
  });
  const bindingsQuery = useInkadeThreadBindings(
    resolvedDocumentId ? { targetType: "document", targetId: resolvedDocumentId } : {},
    {
      enabled: secondaryQueriesEnabled && isOnline,
    },
  );
  const workspaceDocsQuery = useInfiniteInkadeDocuments(
    {},
    { enabled: isConnected && workspaceDocsPoolEnabled },
  );
  const spacesQuery = useInkadeSpaces({ enabled: isConnected && !isAccessDeniedError });
  const preferencesQuery = useInkadePreferences({
    enabled: isConnected && !isAccessDeniedError,
  });
  const showAiShortcuts = preferencesQuery.data?.preferences.layout.showAiShortcuts ?? true;
  const syncState = useSyncEngineState();

  const comments = useMemo(() => commentsQuery.data ?? [], [commentsQuery.data]);
  const backlinks = useMemo(() => backlinksQuery.data ?? [], [backlinksQuery.data]);
  const relatedDocs = useMemo(
    () => (relatedQuery.data ?? []).slice(0, RELATED_DOCS_FETCH_LIMIT),
    [relatedQuery.data],
  );
  const outlineNodes = document?.kind === DOCUMENT_KINDS.byKey.Outline ? outlineQuery.data : undefined;
  const bindings = useMemo(() => bindingsQuery.data ?? [], [bindingsQuery.data]);
  const workspaceDocs = useWorkspaceDocumentPool(workspaceDocsQuery.documents, {
    enabled: isConnected && workspaceDocsPoolEnabled,
  });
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
        getOwnerKey: resolveMobileCrashDraftOwnerKey,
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
                    version: mergedVersion,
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
    isAccessDeniedError,
    showAiShortcuts,
    commentsLoaded: commentsQuery.isSuccess,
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
