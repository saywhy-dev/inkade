import type {
  DocumentId,
  DocumentSummary,
  HighlightComment,
  Space,
} from "@inkade/core";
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
import { useMemo } from "react";
import { useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { EMPTY_DOCS, EMPTY_HIGHLIGHTS, EMPTY_SPACES } from "./types.ts";

export interface UseDocumentSecondaryQueriesOptions {
  readonly documentId: DocumentId;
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
  const bindingsQuery = useInkadeThreadBindings({ documentId });
  const highlightsQuery = useInkadeHighlights(documentId);

  const doc = docQuery.data ?? null;
  const spaceSchemaQuery = useInkadeSpaceSchema(doc?.spaceId);
  const spaceSchemaFields = useMemo(
    () => spaceSchemaQuery.data?.fields ?? [],
    [spaceSchemaQuery.data],
  );
  const editing =
    isReadOnly || doc === null || doc.kind === "outline"
      ? false
      : viewModeOverride !== null
        ? viewModeOverride === "edit"
        : doc.kind === "article";

  const activeHighlights = highlightsQuery.data ?? EMPTY_HIGHLIGHTS;
  const commentThreadsQuery = useInkadeCommentThreads(doc ? documentId : undefined, "all");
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

  const templatesQuery = useInkadeTemplates("article", { enabled: editing });
  const primaryOutlineNodesQuery = useInkadeOutlineNodes(
    doc && doc.kind === "outline" ? documentId : undefined,
  );
  const revisionsQuery = useInkadeRevisions(doc ? documentId : undefined);
  const shareLinksQuery = useInkadeShareLinks(documentId, {
    enabled: Boolean(doc && shareOpen),
  });
  const agentDiffQuery = useInkadeRevisionDiff(
    documentId,
    Math.max(1, (doc?.version ?? 1) - 1),
    doc?.version ?? 1,
    { enabled: Boolean(doc && showAgentDiff && doc.version > 1) },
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
  const activeShareLinks = (shareLinksQuery.data ?? []).filter((link) => !link.revokedAt);
  const buildPublicShareUrl = (token: string): string => {
    const base =
      environment.documentBaseUrl ?? client.getConnectionConfig().baseUrl ?? "";
    const trimmed = base.endsWith("/") ? base.slice(0, -1) : base;
    const path = `/share/${encodeURIComponent(token)}`;
    return trimmed ? `${trimmed}${path}` : path;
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
