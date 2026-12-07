import type {
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  HighlightComment,
  OutlineNode,
  Space,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeBridgeSessions,
  useInkadeClient,
  useInkadeCommentThreads,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeHighlights,
  useInkadeOutlineNodes,
  useInkadeRevisionDiff,
  useInkadeRevisions,
  useInkadeShareLinks,
  useInkadeSpaces,
  useInkadeSpaceSchema,
  useInkadeTemplates,
  useInkadeThreadBindings,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { buildPublicShareUrl as buildCanonicalPublicShareUrl } from "../../lib/public-urls.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useOutlineEmergencyRecovery } from "../shell/unload-draft-persistence.ts";
import { filterActiveShareLinks } from "./share/ShareLinkRow.tsx";
import { EMPTY_DOCS, EMPTY_HIGHLIGHTS, EMPTY_SPACES } from "./types.ts";

export interface UseDocumentSecondaryQueriesOptions {
  readonly documentId?: DocumentId | undefined;
  readonly draftDoc?: DocumentRecord | null | undefined;
  readonly today: string;
  readonly isReadOnly: boolean;
  readonly viewModeOverride: "edit" | "read" | null;
  readonly showAgentDiff: boolean;
  readonly shareOpen: boolean;
  readonly spacesProp?: readonly Space[] | undefined;
  readonly workspaceDocsProp?: readonly DocumentSummary[] | undefined;
}

export function useDocumentSecondaryQueries({
  documentId,
  draftDoc,
  today,
  isReadOnly,
  viewModeOverride,
  showAgentDiff,
  shareOpen,
  spacesProp,
  workspaceDocsProp,
}: UseDocumentSecondaryQueriesOptions) {
  const client = useInkadeClient();
  const environment = useShellEnvironment();

  const spacesQuery = useInkadeSpaces({ enabled: spacesProp === undefined });
  const allDocsQuery = useInkadeDocuments(
    { limit: 300 },
    { enabled: workspaceDocsProp === undefined },
  );

  const spaces = spacesProp ?? spacesQuery.data ?? EMPTY_SPACES;
  const workspaceDocs = workspaceDocsProp ?? allDocsQuery.data ?? EMPTY_DOCS;

  const docQuery = useInkadeDocument(documentId);
  const bindingsQuery = useInkadeThreadBindings(
    documentId ? { documentId } : {},
    { enabled: Boolean(documentId) },
  );
  const highlightsQuery = useInkadeHighlights(documentId);

  const doc = documentId ? (docQuery.data ?? draftDoc ?? null) : (draftDoc ?? null);
  const spaceSchemaQuery = useInkadeSpaceSchema(doc?.spaceId);
  const spaceSchemaFields = useMemo(
    () => spaceSchemaQuery.data?.fields ?? [],
    [spaceSchemaQuery.data],
  );
  const kindCaps = doc ? DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities : null;
  const editing =
    isReadOnly || !kindCaps?.supportsDirectMarkdownEdit
      ? false
      : viewModeOverride !== null
        ? viewModeOverride === "edit"
        : kindCaps.supportsYjs;

  const activeHighlights = highlightsQuery.data ?? EMPTY_HIGHLIGHTS;
  const commentThreadsQuery = useInkadeCommentThreads(documentId, "all");
  const bridgeSessionsQuery = useInkadeBridgeSessions(
    { status: "online" },
    { enabled: !isReadOnly },
  );
  const commentsByHighlightId = useMemo<Readonly<Record<string, readonly HighlightComment[]>>>(
    () => {
      const threads = commentThreadsQuery.data ?? [];
      if (threads.length === 0) return {};
      const map: Record<string, readonly HighlightComment[]> = {};
      for (const thread of threads) {
        map[thread.highlight.id] = thread.comments;
      }
      return map;
    },
    [commentThreadsQuery.data],
  );
  const onlineBridgeSessions = bridgeSessionsQuery.data ?? [];

  const allTemplatesQuery = useInkadeTemplates(undefined, { enabled: !isReadOnly });
  const templatesQuery = useMemo(
    () => ({
      ...allTemplatesQuery,
      data: (allTemplatesQuery.data ?? []).filter((tpl) => tpl.kind === "article"),
    }),
    [allTemplatesQuery],
  );
  const primaryOutlineNodesQuery = useInkadeOutlineNodes(
    documentId && doc?.kind === "outline" ? documentId : undefined,
  );
  const queryClient = useQueryClient();
  const recoverableOutlineDocId =
    !isReadOnly && documentId && doc?.kind === "outline" ? documentId : undefined;
  const applyPrimaryOutlineNodesToCache = useCallback(
    (nextNodes: readonly OutlineNode[]) => {
      if (!recoverableOutlineDocId) return;
      queryClient.setQueryData(inkadeQueryKeys.outlineNodes(recoverableOutlineDocId), nextNodes);
    },
    [queryClient, recoverableOutlineDocId],
  );
  const handleOutlineRecoverySuccess = useCallback(() => {
    if (!recoverableOutlineDocId) return;
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(recoverableOutlineDocId) });
  }, [queryClient, recoverableOutlineDocId]);
  useOutlineEmergencyRecovery({
    documentId: recoverableOutlineDocId,
    loadedNodes: primaryOutlineNodesQuery.data,
    isFetching: primaryOutlineNodesQuery.isFetching,
    applyNodesToCache: applyPrimaryOutlineNodesToCache,
    onReplaySuccess: handleOutlineRecoverySuccess,
  });
  const revisionsQuery = useInkadeRevisions(documentId);
  const shareLinksQuery = useInkadeShareLinks(documentId, {
    enabled: Boolean(documentId && shareOpen),
  });
  const agentDiffQuery = useInkadeRevisionDiff(
    documentId,
    Math.max(1, (doc?.version ?? 1) - 1),
    doc?.version ?? 1,
    { enabled: Boolean(documentId && doc && showAgentDiff && doc.version > 1) },
  );

  const latestRevision = useMemo(() => {
    const revs = revisionsQuery.data ?? [];
    if (!doc) return null;
    return revs.find((r) => r.version === doc.version) ?? revs[0] ?? null;
  }, [revisionsQuery.data, doc]);

  const previousRevision = useMemo(() => {
    const revs = revisionsQuery.data ?? [];
    if (!doc || doc.version <= 1) return null;
    return revs.find((r) => r.version === doc.version - 1) ?? null;
  }, [revisionsQuery.data, doc]);

  const spaceObj = doc ? (spaces.find((s) => s.id === doc.spaceId) ?? null) : null;
  const spaceName = spaceObj?.name ?? doc?.spaceId ?? "";
  const activeSpaces = spaces.filter((s) => s.archivedAt === null);
  const isViewingTodayDaily = doc?.kind === "outline" && doc?.dailyDate === today;
  const secondaryDocs = doc
    ? workspaceDocs.filter(
        (d) =>
          d.id !== doc.id &&
          d.trashedAt === null &&
          !(doc.dailyDate && d.dailyDate === doc.dailyDate),
      )
    : EMPTY_DOCS;
  const activeShareLinks = useMemo(
    () => filterActiveShareLinks(shareLinksQuery.data),
    [shareLinksQuery.data],
  );
  const buildPublicShareUrl = (token: string): string => {
    const base =
      environment.documentBaseUrl ?? client.getConnectionConfig().baseUrl ?? "";
    return buildCanonicalPublicShareUrl(base, token);
  };
  const revisionCount = revisionsQuery.data?.length ?? doc?.version ?? 1;

  return {
    spaces,
    workspaceDocs,
    docQuery,
    doc,
    editing,
    spaceSchemaFields,
    bindingsQuery,
    highlightsQuery,
    activeHighlights,
    commentsByHighlightId,
    onlineBridgeSessions,
    allTemplatesQuery,
    templatesQuery,
    primaryOutlineNodesQuery,
    revisionsQuery,
    shareLinksQuery,
    agentDiffQuery,
    latestRevision,
    previousRevision,
    spaceObj,
    spaceName,
    activeSpaces,
    isViewingTodayDaily,
    secondaryDocs,
    activeShareLinks,
    buildPublicShareUrl,
    revisionCount,
  };
}
