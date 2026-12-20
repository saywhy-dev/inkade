import {
  ACTOR_TYPES,
  ADE_THREAD_STATUSES,
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  evaluateScopeAccess,
  INBOX_FEED_KINDS,
  InkadeError,
  isInboxArchivedDocument,
  isInboxSnoozeActive,
  resolveInboxSpaceId,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
  type InboxFeedAgentUpdateItem,
  type InboxFeedCounts,
  type InboxFeedItem,
  type InboxFeedResponse,
  type InboxFeedTriageItem,
  type OpenEntityType,
  type OutlineNodeId,
  type ParsedInboxFeedQuery,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import { buildEntityScopePushdown, buildScopeFilter, getAllWorkspaceSpaces } from "./scope-guard.ts";

/** Keyset cursor shape, derived from the kernel store so no legacy port type leaks out. */
type InboxFeedKeysetCursor = NonNullable<
  NonNullable<
    Parameters<InkadeDbKernel["proseTree"]["listInboxCandidateDocuments"]>[1]
  >["before"]
>;

interface InboxFeedCursor {
  readonly updatedAt: string;
  readonly entityKey: string;
}

function encodeCursor(item: InboxFeedItem): string {
  const payload = JSON.stringify({ updatedAt: item.updatedAt, entityKey: item.id });
  return Buffer.from(payload, "utf8").toString("base64url");
}

function decodeCursor(raw: string): InboxFeedCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const candidate = parsed as Partial<InboxFeedCursor>;
      if (typeof candidate.updatedAt === "string" && typeof candidate.entityKey === "string") {
        return { updatedAt: candidate.updatedAt, entityKey: candidate.entityKey };
      }
    }
  } catch (error) {
    if (error instanceof Error) throw new InkadeError("VALIDATION_ERROR", "Invalid inbox feed cursor");
  }
  throw new InkadeError("VALIDATION_ERROR", "Invalid inbox feed cursor");
}

function compareFeedItemsDesc(a: InboxFeedItem, b: InboxFeedItem): number {
  if (a.updatedAt > b.updatedAt) return -1;
  if (a.updatedAt < b.updatedAt) return 1;
  if (a.id > b.id) return -1;
  if (a.id < b.id) return 1;
  return 0;
}

function isAfterCursor(item: InboxFeedItem, cursor: InboxFeedCursor): boolean {
  if (item.updatedAt < cursor.updatedAt) return true;
  if (item.updatedAt > cursor.updatedAt) return false;
  return item.id < cursor.entityKey;
}

function resolveDocStreamBeforeCursor(
  cursor: InboxFeedCursor | null,
  prefix: "triage:" | "agent_update:",
): InboxFeedKeysetCursor | undefined {
  if (!cursor) return undefined;
  if (cursor.entityKey.startsWith(prefix)) {
    return { updatedAt: cursor.updatedAt, id: cursor.entityKey.slice(prefix.length) };
  }
  return prefix < cursor.entityKey
    ? { updatedAt: cursor.updatedAt, id: "\uffff" }
    : { updatedAt: cursor.updatedAt, id: "" };
}

function resolveCommentBeforeCursor(cursor: InboxFeedCursor | null): InboxFeedKeysetCursor | undefined {
  if (!cursor) return undefined;
  if (cursor.entityKey.startsWith("triage:") || cursor.entityKey.startsWith("thread_waiting:")) {
    return { updatedAt: cursor.updatedAt, id: "\uffff" };
  }
  if (cursor.entityKey.startsWith("agent_update:")) {
    return { updatedAt: cursor.updatedAt, id: "" };
  }
  return { updatedAt: cursor.updatedAt, id: cursor.entityKey };
}

function isBindingWaiting(binding: AdeThreadBinding): boolean {
  return binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput || Boolean(binding.pendingApproval && !binding.pendingApproval.decision);
}

function resolveWaitingTargetScopeEntityType(entityType: OpenEntityType): OpenEntityType {
  return entityType === CORE_ENTITY_TYPES.byKey.OutlineNode ? "document" : entityType;
}

function toTriageFeedItems(
  docs: readonly DocumentSummary[],
  includeRead: boolean,
  nowMs: number,
): InboxFeedTriageItem[] {
  const items: InboxFeedTriageItem[] = [];
  for (const doc of docs) {
    const archivedOrSnoozed = isInboxArchivedDocument(doc) || isInboxSnoozeActive(doc.triage?.snoozedUntil, nowMs);
    if (!archivedOrSnoozed || includeRead) {
      items.push({
        kind: "triage", id: `triage:${doc.id}`, documentId: doc.id, spaceId: doc.spaceId,
        documentKind: doc.kind, title: doc.title, updatedAt: doc.updatedAt, isRead: archivedOrSnoozed, document: doc,
      });
    }
  }
  items.sort(compareFeedItemsDesc);
  return items;
}

function toAgentUpdateFeedItems(docs: readonly DocumentSummary[], includeRead: boolean): InboxFeedAgentUpdateItem[] {
  const items: InboxFeedAgentUpdateItem[] = [];
  for (const doc of docs) {
    if (doc.unreadAgentUpdate || (includeRead && doc.lastEditedByType === ACTOR_TYPES.byKey.Agent)) {
      items.push({
        kind: "agent_update", id: `agent_update:${doc.id}`, documentId: doc.id, spaceId: doc.spaceId,
        documentKind: doc.kind, title: doc.title, updatedAt: doc.updatedAt, isRead: !doc.unreadAgentUpdate, document: doc,
      });
    }
  }
  items.sort(compareFeedItemsDesc);
  return items;
}

function filterAccessibleDocsMap(
  principal: Principal,
  allSpaces: readonly Space[],
  batches: readonly (readonly DocumentSummary[])[],
): Map<string, DocumentSummary> {
  const visible = new Map<string, DocumentSummary>();
  for (const docs of batches) {
    for (const doc of docs) {
      if (visible.has(doc.id)) continue;
      if (evaluateScopeAccess(principal.scope, "read", { entityType: "document", spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier }, allSpaces).allowed) {
        visible.set(doc.id, doc);
      }
    }
  }
  return visible;
}

/** Merge pre-sorted descending streams up to `pageSize` items and detect remaining rows. */
function mergeSortedStreamsPage(
  streams: readonly (readonly InboxFeedItem[])[],
  cursor: InboxFeedCursor | null,
  pageSize: number,
): { readonly items: readonly InboxFeedItem[]; readonly hasMore: boolean } {
  const cursors = streams.map((stream) => {
    if (!cursor) return 0;
    let idx = 0;
    while (idx < stream.length) {
      const entry = stream[idx];
      if (!entry || isAfterCursor(entry, cursor)) break;
      idx += 1;
    }
    return idx;
  });

  const collected: InboxFeedItem[] = [];
  while (collected.length < pageSize) {
    let bestStream = -1;
    let bestItem: InboxFeedItem | null = null;
    for (let i = 0; i < streams.length; i += 1) {
      const stream = streams[i];
      const cursorIdx = cursors[i];
      const candidate = stream && cursorIdx !== undefined ? stream[cursorIdx] : undefined;
      if (!candidate) continue;
      if (!bestItem || compareFeedItemsDesc(candidate, bestItem) < 0) {
        bestItem = candidate;
        bestStream = i;
      }
    }
    if (bestStream < 0 || !bestItem) break;
    collected.push(bestItem);
    cursors[bestStream] = (cursors[bestStream] ?? 0) + 1;
  }

  const hasMore = streams.some((stream, i) => (cursors[i] ?? 0) < stream.length);
  return { items: collected, hasMore };
}

interface ResolvedOutlineNodeMeta {
  readonly docId: DocumentId | null;
  readonly deleted: boolean;
  readonly title: string | null;
}

export class InboxFeedService {
  constructor(private readonly kernel: InkadeDbKernel) {}

  private async resolveWaitingTargetDetails(
    principal: Principal,
    binding: AdeThreadBinding,
    visibleDocsById: ReadonlyMap<string, DocumentSummary>,
    extraDocsById: ReadonlyMap<string, DocumentSummary | null>,
    tasksById: ReadonlyMap<string, TaskRecord | null>,
    projectsById: ReadonlyMap<string, ProjectRecord | null>,
    outlineNodesById: ReadonlyMap<string, ResolvedOutlineNodeMeta>,
  ): Promise<{ readonly spaceId: SpaceId | null; readonly tags: readonly string[]; readonly targetTitle: string } | null> {
    const { entityType, entityId } = binding.target;
    if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
      const doc = visibleDocsById.get(entityId) ?? extraDocsById.get(entityId) ?? null;
      return !doc || doc.trashedAt !== null || doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User
        ? null
        : { spaceId: doc.spaceId, tags: doc.tags, targetTitle: doc.title };
    }
    if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
      const nodeMeta = outlineNodesById.get(entityId);
      if (!nodeMeta || !nodeMeta.docId || nodeMeta.deleted) return null;
      const doc = visibleDocsById.get(nodeMeta.docId) ?? extraDocsById.get(nodeMeta.docId) ?? null;
      return !doc || doc.trashedAt !== null || doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User
        ? null
        : { spaceId: doc.spaceId, tags: doc.tags, targetTitle: nodeMeta.title || doc.title };
    }
    if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
      const task = tasksById.get(entityId) ?? null;
      return !task || task.trashedAt !== null ? null : { spaceId: task.spaceId, tags: task.tags, targetTitle: task.title };
    }
    if (entityType === CORE_ENTITY_TYPES.byKey.Project) {
      const project = projectsById.get(entityId) ?? null;
      if (!project || project.archivedAt !== null) return null;
      const tags = await this.kernel.object.listTagsForEntity(principal.workspaceId, "project", project.id);
      return { spaceId: project.spaceId, tags, targetTitle: project.name };
    }
    const tags = await this.kernel.object.listTagsForEntity(principal.workspaceId, entityType, entityId);
    return { spaceId: binding.spaceId ?? null, tags, targetTitle: binding.title };
  }

  private async resolveWaitingBindingMeta(
    principal: Principal,
    binding: AdeThreadBinding,
    visibleDocsById: ReadonlyMap<string, DocumentSummary>,
    extraDocsById: ReadonlyMap<string, DocumentSummary | null>,
    tasksById: ReadonlyMap<string, TaskRecord | null>,
    projectsById: ReadonlyMap<string, ProjectRecord | null>,
    outlineNodesById: ReadonlyMap<string, ResolvedOutlineNodeMeta>,
    allSpaces: readonly Space[],
  ): Promise<{ readonly spaceId: SpaceId; readonly targetTitle: string } | null> {
    const details = await this.resolveWaitingTargetDetails(
      principal, binding, visibleDocsById, extraDocsById, tasksById, projectsById, outlineNodesById,
    );
    if (!details || !details.spaceId) return null;
    const allowed = evaluateScopeAccess(
      principal.scope, "read", { entityType: resolveWaitingTargetScopeEntityType(binding.target.entityType), spaceId: details.spaceId, tags: details.tags }, allSpaces,
    ).allowed;
    return allowed ? { spaceId: details.spaceId, targetTitle: details.targetTitle } : null;
  }

  private async loadWaitingTargets(
    principal: Principal,
    eligible: readonly AdeThreadBinding[],
    visibleDocsById: ReadonlyMap<string, DocumentSummary>,
  ) {
    const missingDocIds = new Set<DocumentId>();
    const missingTaskIds = new Set<string>();
    const missingProjectIds = new Set<ProjectId>();
    const outlineNodeIds = new Set<OutlineNodeId>();
    for (const binding of eligible) {
      if (binding.target.entityType === CORE_ENTITY_TYPES.byKey.Document && !visibleDocsById.has(binding.target.entityId)) {
        missingDocIds.add(asDocumentId(binding.target.entityId));
      } else if (binding.target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
        missingTaskIds.add(binding.target.entityId);
      } else if (binding.target.entityType === CORE_ENTITY_TYPES.byKey.Project) {
        missingProjectIds.add(asProjectId(binding.target.entityId));
      } else if (binding.target.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
        outlineNodeIds.add(asOutlineNodeId(binding.target.entityId));
      }
    }

    const outlineNodesById = new Map<string, ResolvedOutlineNodeMeta>();
    if (outlineNodeIds.size > 0) {
      await Promise.all([...outlineNodeIds].map(async (nodeId) => {
        const docId = await this.kernel.proseTree.findDocumentIdByNodeId(principal.workspaceId, nodeId);
        if (!docId) {
          outlineNodesById.set(nodeId, { docId: null, deleted: true, title: null });
          return;
        }
        const node = await this.kernel.proseTree.getOutlineNodeById(docId, nodeId);
        outlineNodesById.set(nodeId, { docId, deleted: !node || node.deletedAt !== null, title: node?.contentText.trim() || null });
        if (!visibleDocsById.has(docId)) missingDocIds.add(docId);
      }));
    }

    const extraDocsById = new Map<string, DocumentSummary | null>();
    const tasksById = new Map<string, TaskRecord | null>();
    const projectsById = new Map<string, ProjectRecord | null>();
    await Promise.all([
      ...[...missingDocIds].map(async (docId) =>
        extraDocsById.set(docId, await this.kernel.proseTree.getDocumentById(principal.workspaceId, docId)),
      ),
      ...[...missingTaskIds].map(async (taskId) =>
        tasksById.set(taskId, await this.kernel.work.getTaskById(principal.workspaceId, asTaskId(taskId))),
      ),
      ...[...missingProjectIds].map(async (projectId) =>
        projectsById.set(projectId, await this.kernel.work.getProjectById(principal.workspaceId, projectId)),
      ),
    ]);
    return { extraDocsById, tasksById, projectsById, outlineNodesById };
  }

  private async collectThreadWaitingItems(
    principal: Principal,
    bindings: readonly AdeThreadBinding[],
    visibleDocsById: ReadonlyMap<string, DocumentSummary>,
    allSpaces: readonly Space[],
    includeRead: boolean,
  ): Promise<InboxFeedItem[]> {
    const eligible = bindings.filter((b) => isBindingWaiting(b) || (includeRead && Boolean(b.pendingApproval?.decision)));
    if (eligible.length === 0) return [];
    const { extraDocsById, tasksById, projectsById, outlineNodesById } = await this.loadWaitingTargets(principal, eligible, visibleDocsById);
    const items: InboxFeedItem[] = [];
    for (const binding of eligible) {
      const meta = await this.resolveWaitingBindingMeta(principal, binding, visibleDocsById, extraDocsById, tasksById, projectsById, outlineNodesById, allSpaces);
      if (!meta) continue;
      const waiting = isBindingWaiting(binding);
      items.push({
        kind: "thread_waiting", id: `thread_waiting:${binding.id}`, bindingId: binding.id,
        target: binding.target, targetTitle: meta.targetTitle, spaceId: meta.spaceId,
        title: binding.title, adeKind: binding.adeKind, status: binding.status, lastSummary: binding.lastSummary,
        pendingApproval: binding.pendingApproval ?? null, updatedAt: binding.lastSyncedAt, isRead: !waiting, binding,
      });
    }
    items.sort(compareFeedItemsDesc);
    return items;
  }

  async getInboxFeed(principal: Principal, query: ParsedInboxFeedQuery): Promise<InboxFeedResponse> {
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      return {
        items: [], nextCursor: null,
        counts: { total: 0, unread: 0, triage: 0, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
      };
    }

    const parsedCursor = query.cursor ? decodeCursor(query.cursor) : null;
    const pageFetchLimit = query.limit + 1;
    const nowIso = new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const inboxSpaceId = resolveInboxSpaceId(allSpaces);
    const docPushdown = buildEntityScopePushdown(principal, allSpaces, "document");
    const commentPushdown = buildEntityScopePushdown(principal, allSpaces, "entity_comment");
    const needTriage = !query.kind || query.kind === INBOX_FEED_KINDS.byKey.Triage;
    const needAgentUpdate = !query.kind || query.kind === INBOX_FEED_KINDS.byKey.AgentUpdate;
    const needCommentReply = !query.kind || query.kind === INBOX_FEED_KINDS.byKey.CommentReply;

    const docQueryBase = {
      inboxSpaceId,
      spaceIds: docPushdown.filter.spaceIds,
      allowedEntityTypes: docPushdown.filter.allowedEntityTypes,
      tagAllowlist: docPushdown.filter.tagAllowlist,
      includeRead: query.includeRead,
      nowIso,
    };

    const [triageDocs, agentDocs, docCounts, bindings, rawCommentReplies, commentCounts] = await Promise.all([
      docPushdown.isEmpty || !needTriage
        ? Promise.resolve([] as readonly DocumentSummary[])
        : this.kernel.proseTree.listInboxCandidateDocuments(principal.workspaceId, {
            ...docQueryBase,
            stream: "triage",
            before: resolveDocStreamBeforeCursor(parsedCursor, "triage:"),
            limit: pageFetchLimit,
          }),
      docPushdown.isEmpty || !needAgentUpdate
        ? Promise.resolve([] as readonly DocumentSummary[])
        : this.kernel.proseTree.listInboxCandidateDocuments(principal.workspaceId, {
            ...docQueryBase,
            stream: "agent_update",
            before: resolveDocStreamBeforeCursor(parsedCursor, "agent_update:"),
            limit: pageFetchLimit,
          }),
      docPushdown.isEmpty
        ? Promise.resolve({ triage: 0, triageUnread: 0, agentUpdate: 0, agentUpdateUnread: 0 })
        : this.kernel.proseTree.countInboxCandidateDocuments(principal.workspaceId, docQueryBase),
      this.kernel.object.listThreadBindings(principal.workspaceId),
      commentPushdown.isEmpty || !needCommentReply
        ? Promise.resolve([] as readonly InboxFeedItem[])
        : this.kernel.object.listInboxCommentReplies(principal.workspaceId, {
            ...commentPushdown.filter,
            includeRead: query.includeRead,
            before: resolveCommentBeforeCursor(parsedCursor),
            limit: pageFetchLimit,
          }),
      commentPushdown.isEmpty
        ? Promise.resolve({ total: 0, unread: 0 })
        : this.kernel.object.countInboxCommentReplies(principal.workspaceId, {
            ...commentPushdown.filter,
            includeRead: query.includeRead,
          }),
    ]);

    const visibleDocsById = filterAccessibleDocsMap(principal, allSpaces, [triageDocs, agentDocs]);
    const triageItems = toTriageFeedItems(triageDocs.filter((d) => visibleDocsById.has(d.id)), query.includeRead, nowMs);
    const agentItems = toAgentUpdateFeedItems(agentDocs.filter((d) => visibleDocsById.has(d.id)), query.includeRead);
    const threadItems = await this.collectThreadWaitingItems(principal, bindings, visibleDocsById, allSpaces, query.includeRead);
    const commentItems = [...rawCommentReplies].sort(compareFeedItemsDesc);

    const counts: InboxFeedCounts = {
      total: docCounts.triage + docCounts.agentUpdate + threadItems.length + commentCounts.total,
      unread:
        docCounts.triageUnread +
        docCounts.agentUpdateUnread +
        threadItems.filter((item) => !item.isRead).length +
        commentCounts.unread,
      triage: docCounts.triage,
      agent_update: docCounts.agentUpdate,
      thread_waiting: threadItems.length,
      comment_reply: commentCounts.total,
    };

    const streams = query.kind
      ? [
          query.kind === INBOX_FEED_KINDS.byKey.Triage
            ? triageItems
            : query.kind === INBOX_FEED_KINDS.byKey.AgentUpdate
              ? agentItems
              : query.kind === INBOX_FEED_KINDS.byKey.ThreadWaiting
                ? threadItems
                : commentItems,
        ]
      : [triageItems, agentItems, threadItems, commentItems];

    const { items, hasMore } = mergeSortedStreamsPage(streams, parsedCursor, query.limit);
    const lastItem = items.at(-1);
    return { items, nextCursor: hasMore && lastItem ? encodeCursor(lastItem) : null, counts };
  }
}
