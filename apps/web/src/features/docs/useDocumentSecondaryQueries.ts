import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import type {
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  EntityCommentRecord,
  OutlineNode,
  Space,
} from "@inkade/core";
import { isBindingActiveForAgentMention } from "@inkade/editor/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAttachments,
  useInkadeBridgeSessions,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeEntityComments,
  useInkadeOutlineNodes,
  useInkadePropertySchemas,
  useInkadeRevisions,
  useInkadeShareLinks,
  useInkadeSpaces,
  useInkadeTemplates,
  usePendingCreateEntity,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
import { buildPublicShareUrl as buildCanonicalPublicShareUrl } from "../../lib/public-urls.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useOutlineEmergencyRecovery } from "../shell/unload-draft-persistence.ts";
import { filterActiveShareLinks, filterVisibleShareLinks } from "./share/ShareLinkRow.tsx";
import { EMPTY_COMMENTS, EMPTY_DOCS, EMPTY_SPACES } from "./types.ts";
import { DOCUMENT_KINDS, PROPERTY_FIELD_TYPES, PROPERTY_SCHEMA_SCOPE_TYPES, BRIDGE_SESSION_STATUSES, CORE_ENTITY_TYPES } from "@inkade/core";
import { WEB_DOC_VIEW_MODES, type WebDocViewMode } from "../shell/navigation.ts";

export interface UseDocumentSecondaryQueriesOptions {
  readonly documentId?: DocumentId | undefined;
  readonly draftDoc?: DocumentRecord | null | undefined;
  readonly today: string;
  readonly isReadOnly: boolean;
  readonly viewModeOverride: WebDocViewMode | null;
  readonly shareOpen: boolean;
  readonly revisionsEnabled?: boolean | undefined;
  readonly templatesEnabled?: boolean | undefined;
  readonly bridgeSessionsEnabled?: boolean | undefined;
  readonly docsListEnabled?: boolean | undefined;
  readonly spacesProp?: readonly Space[] | undefined;
  readonly workspaceDocsProp?: readonly DocumentSummary[] | undefined;
}

function useDocumentOutlineAndRevisionQueries({
  documentId,
  doc,
  isReadOnly,
  shareOpen,
  revisionsEnabled,
  pendingCreate,
}: {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly isReadOnly: boolean;
  readonly shareOpen: boolean;
  readonly revisionsEnabled: boolean;
  readonly pendingCreate: boolean;
}) {
  const queryClient = useQueryClient();
  const primaryOutlineNodesQuery = useInkadeOutlineNodes(
    documentId && doc?.kind === DOCUMENT_KINDS.byKey.Outline ? documentId : undefined,
  );
  const recoverableOutlineDocId = !isReadOnly && documentId && doc?.kind === DOCUMENT_KINDS.byKey.Outline ? documentId : undefined;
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
      void invalidateQueryKey(queryClient, inkadeQueryKeys.document(recoverableOutlineDocId));
    }
  }, [queryClient, recoverableOutlineDocId]);

  useOutlineEmergencyRecovery({
    documentId: recoverableOutlineDocId,
    loadedNodes: primaryOutlineNodesQuery.data,
    isFetching: primaryOutlineNodesQuery.isFetching,
    applyNodesToCache: applyPrimaryOutlineNodesToCache,
    onReplaySuccess: handleOutlineRecoverySuccess,
  });

  const revisionsQuery = useInkadeRevisions(
    pendingCreate || !revisionsEnabled ? undefined : documentId,
    { enabled: Boolean(documentId && !pendingCreate && revisionsEnabled) },
  );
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
  const activeShareLinks = useMemo(() => filterActiveShareLinks(shareLinksQuery.data), [shareLinksQuery.data]);
  const shareLinks = useMemo(() => filterVisibleShareLinks(shareLinksQuery.data), [shareLinksQuery.data]);

  return {
    primaryOutlineNodesQuery,
    revisionsQuery,
    shareLinksQuery,
    latestRevision,
    previousRevision,
    activeShareLinks,
    shareLinks,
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

function resolveSpaceSchemaFields(
  spaceId: DocumentRecord["spaceId"] | undefined,
  schemas: ReturnType<typeof useInkadePropertySchemas>["data"],
) {
  if (!spaceId || !schemas) return [];
  const matched = schemas.find(
    (s) => s.spaceId === spaceId || (s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === spaceId),
  );
  return matched?.fields ?? [];
}

function resolveEditingMode(
  doc: DocumentRecord | null,
  isReadOnly: boolean,
  viewModeOverride: WebDocViewMode | null,
): boolean {
  if (!doc || isReadOnly) return false;
  const kindCaps = DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities;
  if (!kindCaps.supportsDirectMarkdownEdit) return false;
  return viewModeOverride !== null ? viewModeOverride === WEB_DOC_VIEW_MODES.byKey.Edit : kindCaps.supportsYjs;
}

const INKADE_VIEW_FENCE_RE = /^\s{0,3}(?:`{3,}|~{3,})[ \t]*inkade-view\b/m;

/** True when Markdown contains a fenced `inkade-view` block (backtick or tilde fence). */
export function hasInkadeViewFence(markdown: string): boolean {
  return INKADE_VIEW_FENCE_RE.test(markdown);
}

function shouldEnableWorkspaceDocsList(params: {
  readonly hasWorkspaceDocsProp: boolean;
  readonly docsListEnabled: boolean;
  readonly doc: DocumentRecord | null;
  readonly isReadOnly: boolean;
  readonly spaceSchemaFields: ReturnType<typeof resolveSpaceSchemaFields>;
}): boolean {
  if (params.hasWorkspaceDocsProp) return false;
  if (params.docsListEnabled) return true;
  const { doc } = params;
  if (!doc) return false;
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline && !params.isReadOnly) return true;
  if (doc.contentMarkdown.includes("[[")) return true;
  if (hasInkadeViewFence(doc.contentMarkdown)) return true;
  const props = doc.properties;
  if (!props) return false;
  return params.spaceSchemaFields.some(
    (field) => field.type === PROPERTY_FIELD_TYPES.byKey.RelationDoc && props[field.key] != null,
  );
}

export function useDocumentSecondaryQueries({
  documentId,
  draftDoc,
  today,
  isReadOnly,
  viewModeOverride,
  shareOpen,
  revisionsEnabled = false,
  templatesEnabled = false,
  bridgeSessionsEnabled = false,
  docsListEnabled = false,
  spacesProp,
  workspaceDocsProp,
}: UseDocumentSecondaryQueriesOptions) {
  const client = useInkadeClient();
  const environment = useShellEnvironment();
  const pendingCreate = usePendingCreateEntity(documentId);

  const docQuery = useInkadeDocument(documentId);
  const doc = documentId ? (docQuery.data ?? draftDoc ?? null) : (draftDoc ?? null);
  const spacesQuery = useInkadeSpaces({ enabled: spacesProp === undefined });
  const spaceSchemaQuery = useInkadePropertySchemas(
    doc?.spaceId ? { entityType: CORE_ENTITY_TYPES.byKey.Document, scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space, scopeId: doc.spaceId } : {},
    { enabled: Boolean(doc?.spaceId) },
  );
  const spaceSchemaFields = useMemo(
    () => resolveSpaceSchemaFields(doc?.spaceId, spaceSchemaQuery.data),
    [doc?.spaceId, spaceSchemaQuery.data],
  );
  const spaceSchemaLoading = Boolean(
    doc?.spaceId && spaceSchemaQuery.isPending && spaceSchemaQuery.data === undefined,
  );
  const editing = resolveEditingMode(doc, isReadOnly, viewModeOverride);
  const resolvedDocsListEnabled = shouldEnableWorkspaceDocsList({
    hasWorkspaceDocsProp: workspaceDocsProp !== undefined,
    docsListEnabled,
    doc,
    isReadOnly,
    spaceSchemaFields,
  });

  const allDocsQuery = useInkadeDocuments(
    { limit: 300 },
    { enabled: resolvedDocsListEnabled },
  );
  const spaces = spacesProp ?? spacesQuery.data ?? EMPTY_SPACES;
  const workspaceDocs = workspaceDocsProp ?? allDocsQuery.data ?? EMPTY_DOCS;

  const outlineAndRevisions = useDocumentOutlineAndRevisionQueries({
    documentId,
    doc,
    isReadOnly,
    shareOpen,
    revisionsEnabled: Boolean(revisionsEnabled || doc?.unreadAgentUpdate),
    pendingCreate,
  });

  const isOutlineDoc = doc?.kind === DOCUMENT_KINDS.byKey.Outline;
  const targetFilter = documentId ? { targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: documentId } : {};
  const commentsFilter = documentId ? { targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: documentId, limit: 200 } : {};
  const targetEnabled = Boolean(documentId) && !pendingCreate;
  const docBindingsQuery = useWorkspaceThreadBindings(targetFilter, { enabled: targetEnabled });
  const outlineBindingsQuery = useWorkspaceThreadBindings(
    { targetType: CORE_ENTITY_TYPES.byKey.OutlineNode },
    { enabled: targetEnabled && isOutlineDoc },
  );
  const bindingsQuery = useMemo(() => {
    if (!isOutlineDoc) return docBindingsQuery;
    const nodeIds = new Set(
      (outlineAndRevisions.primaryOutlineNodesQuery.data ?? [])
        .filter((node) => node.deletedAt === null)
        .map((node) => String(node.id)),
    );
    const hasDocData = !docBindingsQuery.isPlaceholderData && docBindingsQuery.data !== undefined;
    const hasOutlineData = !outlineBindingsQuery.isPlaceholderData && outlineBindingsQuery.data !== undefined;
    if (!hasDocData && !hasOutlineData) {
      return docBindingsQuery;
    }
    const merged: NonNullable<typeof docBindingsQuery.data>[number][] = [];
    const seenIds = new Set<string>();
    if (hasDocData && docBindingsQuery.data) {
      for (const b of docBindingsQuery.data) {
        if (b.target.entityType === CORE_ENTITY_TYPES.byKey.Document && b.target.entityId === documentId && !seenIds.has(b.id)) {
          seenIds.add(b.id);
          merged.push(b);
        }
      }
    }
    if (hasOutlineData && outlineBindingsQuery.data) {
      for (const b of outlineBindingsQuery.data) {
        if (b.target.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode && nodeIds.has(b.target.entityId) && !seenIds.has(b.id)) {
          seenIds.add(b.id);
          merged.push(b);
        }
      }
    }
    return {
      ...docBindingsQuery,
      data: merged,
      isPending: docBindingsQuery.isPending && outlineBindingsQuery.isPending,
      isFetching: docBindingsQuery.isFetching || outlineBindingsQuery.isFetching,
      isError: docBindingsQuery.isError && outlineBindingsQuery.isError,
      error: docBindingsQuery.error ?? outlineBindingsQuery.error,
    };
  }, [
    docBindingsQuery,
    documentId,
    isOutlineDoc,
    outlineAndRevisions.primaryOutlineNodesQuery.data,
    outlineBindingsQuery,
  ]);
  const commentsQuery = useInkadeEntityComments(commentsFilter, { enabled: targetEnabled });

  const { activeComments, repliesByCommentId } = useMemo(
    () => partitionEntityComments(commentsQuery.data ?? EMPTY_COMMENTS),
    [commentsQuery.data],
  );
  const hasActiveDocumentBinding = useMemo(
    () => (bindingsQuery.data ?? []).some((binding) => isBindingActiveForAgentMention(binding)),
    [bindingsQuery.data],
  );
  const bridgeSessionsQuery = useInkadeBridgeSessions(
    { status: BRIDGE_SESSION_STATUSES.byKey.Online },
    { enabled: !isReadOnly && (bridgeSessionsEnabled || hasActiveDocumentBinding) },
  );
  const attachmentFilter = documentId ? { entityType: "document" as const, entityId: documentId } : {};
  const attachmentsQuery = useInkadeAttachments(attachmentFilter, { enabled: targetEnabled });

  const allTemplatesQuery = useInkadeTemplates(undefined, {
    enabled: !isReadOnly && templatesEnabled,
  });
  const templatesQuery = useMemo(
    () => ({ ...allTemplatesQuery, data: (allTemplatesQuery.data ?? []).filter((tpl) => tpl.kind === DOCUMENT_KINDS.byKey.Article) }),
    [allTemplatesQuery],
  );

  const spaceObj = doc ? (spaces.find((s) => s.id === doc.spaceId) ?? null) : null;
  const secondaryDocs = doc
    ? workspaceDocs.filter((d) => d.id !== doc.id && d.trashedAt === null && !(doc.dailyDate && d.dailyDate === doc.dailyDate))
    : EMPTY_DOCS;
  const buildPublicShareUrl = (token: string): string =>
    buildCanonicalPublicShareUrl(environment.documentBaseUrl ?? client.getConnectionConfig().baseUrl ?? "", token);

  return {
    spaces, workspaceDocs, docQuery, doc, editing, spaceSchemaFields, spaceSchemaLoading, allDocsQuery, bindingsQuery, commentsQuery,
    activeComments, repliesByCommentId, onlineBridgeSessions: bridgeSessionsQuery.data ?? [],
    attachmentsQuery, attachments: attachmentsQuery.data ?? [],
    allTemplatesQuery, templatesQuery, ...outlineAndRevisions, spaceObj, pendingCreate,
    spaceName: spaceObj?.name ?? doc?.spaceId ?? "",
    activeSpaces: spaces.filter((s) => s.archivedAt === null),
    isViewingTodayDaily: doc?.kind === DOCUMENT_KINDS.byKey.Outline && doc?.dailyDate === today,
    secondaryDocs, buildPublicShareUrl,
  };
}
