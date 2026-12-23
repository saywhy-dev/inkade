import { asDocumentId, DOCUMENT_KINDS, resolveDocumentDisplayTitle, type DocumentId, type DocumentRecord, type DocumentSummary, type OutlineNode, type Space, CORE_ENTITY_TYPES } from "@inkade/core";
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
  type WorkspaceDataAdapter,
} from "@inkade/client-runtime";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useWorkspaceDocumentPool } from "../lib/useWorkspaceDocumentPool.ts";
import {
  useMobileWorkspaceDataAdapter,
  useOptionalMobileObjectReplicaController,
  useWorkspaceAdapterValue,
} from "../providers/index.ts";
import { useAppStore } from "../store/app-store.ts";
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

interface LocalDocumentDetailSnapshot {
  readonly document: DocumentRecord | null;
  readonly outlineNodes: readonly OutlineNode[];
  readonly spaces: readonly Space[];
  readonly workspaceDocs: readonly DocumentSummary[];
}

const EMPTY_DOCUMENT_DETAIL: LocalDocumentDetailSnapshot = {
  document: null,
  outlineNodes: [],
  spaces: [],
  workspaceDocs: [],
};

async function readAdapterDocumentDetail(
  adapter: WorkspaceDataAdapter,
  documentId: DocumentId | undefined,
): Promise<LocalDocumentDetailSnapshot> {
  if (!documentId) return EMPTY_DOCUMENT_DETAIL;
  const document = await adapter.documents.get(documentId);
  if (!document) return EMPTY_DOCUMENT_DETAIL;
  const [spaces, workspaceDocs, outlineNodes] = await Promise.all([
    adapter.spaces.list({ includeArchived: false }),
    adapter.documents.list({ trashed: false }),
    document.kind === DOCUMENT_KINDS.byKey.Outline
      ? adapter.outlineNodes.list(document.id)
      : Promise.resolve<readonly OutlineNode[]>([]),
  ]);
  return { document, outlineNodes, spaces, workspaceDocs };
}

function isAccessDeniedDocumentError(localMode: boolean, document: DocumentRecord | undefined, error: unknown): boolean {
  if (localMode || document || !isInkadeApiError(error)) return false;
  return (
    error.status === 403 ||
    error.status === 404 ||
    error.code === "FORBIDDEN" ||
    error.code === "NOT_FOUND"
  );
}

function useResolvedDocumentId(documentId: DocumentId | undefined): DocumentId | undefined {
  const replicaController = useOptionalMobileObjectReplicaController();
  const subscribeReplica = useCallback(
    (listener: () => void) =>
      replicaController ? replicaController.subscribe(listener) : () => undefined,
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
  if (!documentId || !replicaSnapshot) return documentId;
  const mappedDocId =
    replicaController?.resolveEntityId("document", documentId) ??
    replicaSnapshot.canonicalRedirects[`document:${documentId}`] ??
    documentId;
  return mappedDocId ? asDocumentId(mappedDocId) : undefined;
}

function usePendingOutlineHydration(
  pendingCreate: boolean,
  resolvedDocumentId: DocumentId | undefined,
  documentKind: DocumentRecord["kind"] | undefined,
): void {
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  useEffect(() => {
    if (!pendingCreate || !resolvedDocumentId || documentKind !== DOCUMENT_KINDS.byKey.Outline) {
      return;
    }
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
  }, [documentKind, pendingCreate, queryClient, resolvedDocumentId, syncCtx?.replicaStore]);
}

function useDocumentRecordQuery(
  adapter: WorkspaceDataAdapter | null,
  resolvedDocumentId: DocumentId | undefined,
  localMode: boolean,
  remoteEnabled: boolean,
) {
  const detailReader = useCallback(
    (activeAdapter: WorkspaceDataAdapter) => readAdapterDocumentDetail(activeAdapter, resolvedDocumentId),
    [resolvedDocumentId],
  );
  const localDocDetail = useWorkspaceAdapterValue(
    adapter,
    localMode && Boolean(resolvedDocumentId),
    detailReader,
    EMPTY_DOCUMENT_DETAIL,
    `doc-detail:${resolvedDocumentId !== undefined ? resolvedDocumentId : ""}`,
  );
  const remoteDocQuery = useInkadeDocument(resolvedDocumentId, {
    enabled: remoteEnabled && Boolean(resolvedDocumentId),
  });
  const docQuery = useMemo(() => {
    if (!localMode) {
      return {
        data: remoteDocQuery.data,
        isLoading: remoteDocQuery.isLoading,
        isPending: remoteDocQuery.isPending,
        isError: remoteDocQuery.isError,
        error: remoteDocQuery.error,
        refetch: () => remoteDocQuery.refetch(),
      };
    }
    return {
      data: localDocDetail.data.document ?? undefined,
      isLoading: localDocDetail.isPending,
      isPending: localDocDetail.isPending,
      isError: false,
      error: null,
      refetch: () => localDocDetail.refetch(),
    };
  }, [localDocDetail, localMode, remoteDocQuery]);
  return { docQuery, localDocDetail };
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
  const adapter = useMobileWorkspaceDataAdapter();
  const sessionMode = useAppStore((s) => s.sessionMode);
  const localMode = adapter?.mode === "local_only" || sessionMode === "local_only";
  const remoteEnabled = !localMode && isConnected;
  const resolvedDocumentId = useResolvedDocumentId(documentId);
  const { docQuery, localDocDetail } = useDocumentRecordQuery(
    adapter,
    resolvedDocumentId,
    localMode,
    remoteEnabled,
  );
  const document = docQuery.data;
  const isAccessDeniedError = isAccessDeniedDocumentError(localMode, document, docQuery.error);
  const pendingCreate = usePendingCreateEntity(resolvedDocumentId);
  const secondaryQueriesEnabled =
    remoteEnabled && Boolean(resolvedDocumentId) && !pendingCreate && !isAccessDeniedError;

  usePendingOutlineHydration(pendingCreate, resolvedDocumentId, document?.kind);

  const remoteOutlineQuery = useInkadeOutlineNodes(resolvedDocumentId, {
    enabled: secondaryQueriesEnabled && document?.kind === DOCUMENT_KINDS.byKey.Outline,
  });
  const outlineQuery = useMemo(
    () =>
      localMode
        ? {
            ...remoteOutlineQuery,
            data: localDocDetail.data.outlineNodes,
            isLoading: localDocDetail.isPending,
            isPending: localDocDetail.isPending,
          }
        : remoteOutlineQuery,
    [localDocDetail.data.outlineNodes, localDocDetail.isPending, localMode, remoteOutlineQuery],
  );
  const commentsQuery = useInkadeEntityComments(
    resolvedDocumentId ? { targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: resolvedDocumentId } : {},
    { enabled: secondaryQueriesEnabled },
  );
  const backlinksQuery = useInkadeBacklinks(resolvedDocumentId, {
    enabled: secondaryQueriesEnabled && relationsQueriesEnabled && isOnline,
  });
  const relatedQuery = useInkadeRelatedDocuments(resolvedDocumentId, RELATED_DOCS_FETCH_LIMIT, {
    enabled: secondaryQueriesEnabled && relationsQueriesEnabled && isOnline,
  });
  const bindingsQuery = useInkadeThreadBindings(
    resolvedDocumentId ? { targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: resolvedDocumentId } : {},
    {
      enabled: secondaryQueriesEnabled && isOnline,
    },
  );
  const workspaceDocsQuery = useInfiniteInkadeDocuments(
    {},
    { enabled: remoteEnabled && workspaceDocsPoolEnabled },
  );
  const spacesQuery = useInkadeSpaces({ enabled: remoteEnabled && !isAccessDeniedError });
  const preferencesQuery = useInkadePreferences({
    enabled: remoteEnabled && !isAccessDeniedError,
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
  const remoteWorkspaceDocs = useWorkspaceDocumentPool(workspaceDocsQuery.documents, {
    enabled: remoteEnabled && workspaceDocsPoolEnabled,
  });
  const workspaceDocs = localMode ? localDocDetail.data.workspaceDocs : remoteWorkspaceDocs;
  const spaces = useMemo(
    () => (localMode ? localDocDetail.data.spaces : (spacesQuery.data ?? [])),
    [localDocDetail.data.spaces, localMode, spacesQuery.data],
  );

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
