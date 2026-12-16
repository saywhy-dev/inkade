import type {
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  EntityCommentRecord,
  OutlineNode,
  Space,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAttachments,
  useInkadeBridgeSessions,
  useInkadeClient,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeEntityComments,
  useInkadeOutlineNodes,
  useInkadePropertySchemas,
  useInkadeRevisionDiff,
  useInkadeRevisions,
  useInkadeShareLinks,
  useInkadeSpaces,
  useInkadeTemplates,
  usePendingCreateEntity,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
import { buildPublicShareUrl as buildCanonicalPublicShareUrl } from "../../lib/public-urls.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useOutlineEmergencyRecovery } from "../shell/unload-draft-persistence.ts";
import { filterActiveShareLinks } from "./share/ShareLinkRow.tsx";
import { EMPTY_COMMENTS, EMPTY_DOCS, EMPTY_SPACES } from "./types.ts";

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

function useDocumentOutlineAndRevisionQueries({
  documentId,
  doc,
  isReadOnly,
  showAgentDiff,
  shareOpen,
  pendingCreate,
}: {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly isReadOnly: boolean;
  readonly showAgentDiff: boolean;
  readonly shareOpen: boolean;
  readonly pendingCreate: boolean;
}) {
  const queryClient = useQueryClient();
  const primaryOutlineNodesQuery = useInkadeOutlineNodes(
    documentId && doc?.kind === "outline" ? documentId : undefined,
  );
  const recoverableOutlineDocId = !isReadOnly && documentId && doc?.kind === "outline" ? documentId : undefined;
  const applyPrimaryOutlineNodesToCache = useCallback(
    (nextNodes: readonly OutlineNode[]) => {
      if (recoverableOutlineDocId) {
        queryClient.setQueryData(inkadeQueryKeys.outlineNodes(recoverableOutlineDocId), nextNodes);
      }
    },
    [queryClient, recoverableOutlineDocId],
  );
  const handleOutlineRecoverySuccess = useCallback(() => {
    if (recoverableOutlineDocId) {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(recoverableOutlineDocId) });
    }
  }, [queryClient, recoverableOutlineDocId]);

  useOutlineEmergencyRecovery({
    documentId: recoverableOutlineDocId,
    loadedNodes: primaryOutlineNodesQuery.data,
    isFetching: primaryOutlineNodesQuery.isFetching,
    applyNodesToCache: applyPrimaryOutlineNodesToCache,
    onReplaySuccess: handleOutlineRecoverySuccess,
  });

  const revisionsQuery = useInkadeRevisions(pendingCreate ? undefined : documentId);
  const shareLinksQuery = useInkadeShareLinks(pendingCreate ? undefined : documentId, {
    enabled: Boolean(documentId && shareOpen && !pendingCreate),
  });
  const latestRevision = useMemo(() => {
    const revs = revisionsQuery.data ?? [];
    return doc ? (revs.find((r) => r.version === doc.version) ?? revs[0] ?? null) : null;
  }, [revisionsQuery.data, doc]);
  const previousRevision = useMemo(() => {
    const revs = revisionsQuery.data ?? [];
    if (!doc) return null;
    const anchorVersion = latestRevision?.version ?? doc.version;
    let best: (typeof revs)[number] | null = null;
    for (const rev of revs) {
      if (rev.version < anchorVersion && (!best || rev.version > best.version)) {
        best = rev;
      }
    }
    return best;
  }, [revisionsQuery.data, doc, latestRevision]);
  const agentDiffQuery = useInkadeRevisionDiff(
    pendingCreate ? undefined : documentId,
    previousRevision?.version ?? Math.max(1, (doc?.version ?? 1) - 1),
    latestRevision?.version ?? doc?.version ?? 1,
    { enabled: Boolean(documentId && doc && showAgentDiff && previousRevision !== null && !pendingCreate) },
  );
  const activeShareLinks = useMemo(() => filterActiveShareLinks(shareLinksQuery.data), [shareLinksQuery.data]);

  return {
    primaryOutlineNodesQuery,
    revisionsQuery,
    shareLinksQuery,
    agentDiffQuery,
    latestRevision,
    previousRevision,
    activeShareLinks,
    revisionCount: revisionsQuery.data?.length ?? doc?.version ?? 1,
  };
}

export function partitionEntityComments(allComments: readonly EntityCommentRecord[]): {
  readonly activeComments: readonly EntityCommentRecord[];
  readonly repliesByCommentId: Readonly<Record<string, readonly EntityCommentRecord[]>>;
} {
  if (allComments.length === 0) return { activeComments: EMPTY_COMMENTS, repliesByCommentId: {} };
  const roots: EntityCommentRecord[] = [];
  const replies: Record<string, EntityCommentRecord[]> = {};
  for (const comment of allComments) {
    if (comment.deletedAt !== null) continue;
    if (comment.parentId === null) {
      roots.push(comment);
    } else {
      const list = replies[comment.parentId] ?? (replies[comment.parentId] = []);
      list.push(comment);
    }
  }
  for (const list of Object.values(replies)) {
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  return { activeComments: roots, repliesByCommentId: replies };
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
  const pendingCreate = usePendingCreateEntity(documentId);

  const spacesQuery = useInkadeSpaces({ enabled: spacesProp === undefined });
  const allDocsQuery = useInkadeDocuments({ limit: 300 }, { enabled: workspaceDocsProp === undefined });
  const spaces = spacesProp ?? spacesQuery.data ?? EMPTY_SPACES;
  const workspaceDocs = workspaceDocsProp ?? allDocsQuery.data ?? EMPTY_DOCS;

  const docQuery = useInkadeDocument(documentId);
  const bindingsQuery = useWorkspaceThreadBindings(
    documentId ? { targetType: "document", targetId: documentId } : {},
    { enabled: Boolean(documentId) && !pendingCreate },
  );
  const commentsQuery = useInkadeEntityComments(
    documentId ? { targetType: "document", targetId: documentId, limit: 200 } : {},
    { enabled: Boolean(documentId) && !pendingCreate },
  );
  const doc = documentId ? (docQuery.data ?? draftDoc ?? null) : (draftDoc ?? null);
  const spaceSchemaQuery = useInkadePropertySchemas(
    doc?.spaceId ? { entityType: "document", scopeType: "space", scopeId: doc.spaceId } : {},
    { enabled: Boolean(doc?.spaceId) },
  );
  const spaceSchemaFields = useMemo(() => {
    const list = spaceSchemaQuery.data ?? [];
    const matched = list.find(
      (s) => s.spaceId === doc?.spaceId || (s.scopeType === "space" && s.scopeId === doc?.spaceId),
    );
    return matched?.fields ?? [];
  }, [doc?.spaceId, spaceSchemaQuery.data]);

  const kindCaps = doc ? DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities : null;
  const editing =
    isReadOnly || !kindCaps?.supportsDirectMarkdownEdit
      ? false
      : viewModeOverride !== null
        ? viewModeOverride === "edit"
        : kindCaps.supportsYjs;

  const { activeComments, repliesByCommentId } = useMemo(
    () => partitionEntityComments(commentsQuery.data ?? EMPTY_COMMENTS),
    [commentsQuery.data],
  );
  const bridgeSessionsQuery = useInkadeBridgeSessions({ status: "online" }, { enabled: !isReadOnly });
  const attachmentsQuery = useInkadeAttachments(
    documentId ? { entityType: "document", entityId: documentId } : {},
    { enabled: Boolean(documentId) && !pendingCreate },
  );

  const allTemplatesQuery = useInkadeTemplates(undefined, { enabled: !isReadOnly });
  const templatesQuery = useMemo(
    () => ({ ...allTemplatesQuery, data: (allTemplatesQuery.data ?? []).filter((tpl) => tpl.kind === "article") }),
    [allTemplatesQuery],
  );
  const outlineAndRevisions = useDocumentOutlineAndRevisionQueries({
    documentId, doc, isReadOnly, showAgentDiff, shareOpen, pendingCreate,
  });

  const spaceObj = doc ? (spaces.find((s) => s.id === doc.spaceId) ?? null) : null;
  const secondaryDocs = doc
    ? workspaceDocs.filter((d) => d.id !== doc.id && d.trashedAt === null && !(doc.dailyDate && d.dailyDate === doc.dailyDate))
    : EMPTY_DOCS;
  const buildPublicShareUrl = (token: string): string =>
    buildCanonicalPublicShareUrl(environment.documentBaseUrl ?? client.getConnectionConfig().baseUrl ?? "", token);

  return {
    spaces, workspaceDocs, docQuery, doc, editing, spaceSchemaFields, bindingsQuery, commentsQuery,
    activeComments, repliesByCommentId, onlineBridgeSessions: bridgeSessionsQuery.data ?? [],
    attachmentsQuery, attachments: attachmentsQuery.data ?? [],
    allTemplatesQuery, templatesQuery, ...outlineAndRevisions, spaceObj, pendingCreate,
    spaceName: spaceObj?.name ?? doc?.spaceId ?? "",
    activeSpaces: spaces.filter((s) => s.archivedAt === null),
    isViewingTodayDaily: doc?.kind === "outline" && doc?.dailyDate === today,
    secondaryDocs, buildPublicShareUrl,
  };
}
