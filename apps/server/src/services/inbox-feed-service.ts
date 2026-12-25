import {
  ACTOR_TYPES,
  ADE_THREAD_STATUSES,
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  AUDIT_PRINCIPAL_KINDS,
  computeInboxActionCount,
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
  type InboxActionableEntry,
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

/** Max raw keyset pages scanned in one inbox feed request when post-filtering shrinks results. */
const MAX_INBOX_FEED_SCAN_PAGES = 3;

interface InboxFeedCursor {
  readonly updatedAt: string;
  readonly entityKey: string;
}

function encodeCursorValue(cursor: InboxFeedCursor): string {
  const payload = JSON.stringify({ updatedAt: cursor.updatedAt, entityKey: cursor.entityKey });
  return Buffer.from(payload, "utf8").toString("base64url");
}

function compareCursorsDesc(a: InboxFeedCursor, b: InboxFeedCursor): number {
  if (a.updatedAt > b.updatedAt) return -1;
  if (a.updatedAt < b.updatedAt) return 1;
  if (a.entityKey > b.entityKey) return -1;
  if (a.entityKey < b.entityKey) return 1;
  return 0;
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
      if (evaluateScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier }, allSpaces).allowed) {
        visible.set(doc.id, doc);
      }
    }
  }
  return visible;
}

type DocOrTaskTrustTier = DocumentSummary["trustTier"];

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
  ): Promise<{
    readonly spaceId: SpaceId | null;
    readonly tags: readonly string[];
    readonly trustTier: DocOrTaskTrustTier | undefined;
    readonly targetTitle: string;
  } | null> {
    const { entityType, entityId } = binding.target;
    if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
      const doc = visibleDocsById.get(entityId) ?? extraDocsById.get(entityId) ?? null;
      return !doc || doc.trashedAt !== null || doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User
        ? null
        : { spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier, targetTitle: doc.title };
    }
    if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
      const nodeMeta = outlineNodesById.get(entityId);
      if (!nodeMeta || !nodeMeta.docId || nodeMeta.deleted) return null;
      const doc = visibleDocsById.get(nodeMeta.docId) ?? extraDocsById.get(nodeMeta.docId) ?? null;
      return !doc || doc.trashedAt !== null || doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User
        ? null
        : {
            spaceId: doc.spaceId,
            tags: doc.tags,
            trustTier: doc.trustTier,
            targetTitle: nodeMeta.title || doc.title,
          };
    }
    if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
      const task = tasksById.get(entityId) ?? null;
      return !task || task.trashedAt !== null
        ? null
        : {
            spaceId: task.spaceId,
            tags: task.tags,
            trustTier: task.trustTier,
            targetTitle: task.title,
          };
    }
    if (entityType === CORE_ENTITY_TYPES.byKey.Project) {
      const project = projectsById.get(entityId) ?? null;
      if (!project || project.archivedAt !== null) return null;
      const tags = await this.kernel.object.listTagsForEntity(principal.workspaceId, "project", project.id);
      return { spaceId: project.spaceId, tags, trustTier: undefined, targetTitle: project.name };
    }
    const tags = await this.kernel.object.listTagsForEntity(principal.workspaceId, entityType, entityId);
    return { spaceId: binding.spaceId ?? null, tags, trustTier: undefined, targetTitle: binding.title };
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
      principal.scope,
      "read",
      {
        entityType: resolveWaitingTargetScopeEntityType(binding.target.entityType),
        spaceId: details.spaceId,
        tags: details.tags,
        ...(details.trustTier !== undefined ? { trustTier: details.trustTier } : {}),
      },
      allSpaces,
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

  private async fetchRawFeedPage(params: {
    readonly workspaceId: Principal["workspaceId"];
    readonly docPushdownEmpty: boolean;
    readonly commentPushdownEmpty: boolean;
    readonly needTriage: boolean;
    readonly needAgentUpdate: boolean;
    readonly needCommentReply: boolean;
    readonly docQueryBase: Omit<
      Parameters<InkadeDbKernel["proseTree"]["listInboxCandidateDocuments"]>[1],
      "stream" | "before" | "limit"
    >;
    readonly commentFilterBase: Omit<
      NonNullable<Parameters<InkadeDbKernel["object"]["listInboxCommentReplies"]>[1]>,
      "before" | "limit"
    >;
    readonly currentCursor: InboxFeedCursor | null;
    readonly pageFetchLimit: number;
  }): Promise<{
    readonly triageDocs: readonly DocumentSummary[];
    readonly agentDocs: readonly DocumentSummary[];
    readonly rawCommentReplies: readonly InboxFeedItem[];
  }> {
    const [triageDocs, agentDocs, rawCommentReplies] = await Promise.all([
      params.docPushdownEmpty || !params.needTriage
        ? Promise.resolve([] as readonly DocumentSummary[])
        : this.kernel.proseTree.listInboxCandidateDocuments(params.workspaceId, {
            ...params.docQueryBase,
            stream: INBOX_FEED_KINDS.byKey.Triage,
            before: resolveDocStreamBeforeCursor(params.currentCursor, "triage:"),
            limit: params.pageFetchLimit,
          }),
      params.docPushdownEmpty || !params.needAgentUpdate
        ? Promise.resolve([] as readonly DocumentSummary[])
        : this.kernel.proseTree.listInboxCandidateDocuments(params.workspaceId, {
            ...params.docQueryBase,
            stream: INBOX_FEED_KINDS.byKey.AgentUpdate,
            before: resolveDocStreamBeforeCursor(params.currentCursor, "agent_update:"),
            limit: params.pageFetchLimit,
          }),
      params.commentPushdownEmpty || !params.needCommentReply
        ? Promise.resolve([] as readonly InboxFeedItem[])
        : this.kernel.object.listInboxCommentReplies(params.workspaceId, {
            ...params.commentFilterBase,
            before: resolveCommentBeforeCursor(params.currentCursor),
            limit: params.pageFetchLimit,
          }),
    ]);
    return { triageDocs, agentDocs, rawCommentReplies };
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
    const viewerUserId =
      principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? principal.userId : null;
    const needTriage = !query.kind || query.kind === INBOX_FEED_KINDS.byKey.Triage;
    const needAgentUpdate = !query.kind || query.kind === INBOX_FEED_KINDS.byKey.AgentUpdate;
    const needCommentReply = !query.kind || query.kind === INBOX_FEED_KINDS.byKey.CommentReply;

    const docQueryBase = {
      inboxSpaceId,
      spaceIds: docPushdown.filter.spaceIds,
      allowedEntityTypes: docPushdown.filter.allowedEntityTypes,
      allowedTrustTiers: docPushdown.filter.allowedTrustTiers,
      tagAllowlist: docPushdown.filter.tagAllowlist,
      includeRead: query.includeRead,
      nowIso,
    };
    const commentFilterBase = {
      ...commentPushdown.filter,
      // Resolved comments are always excluded from the inbox feed even when `includeRead: true`
      // is requested to preserve snoozed documents.
      includeRead: false,
      viewerUserId,
    };

    const [docCounts, bindings, commentCounts] = await Promise.all([
      docPushdown.isEmpty
        ? Promise.resolve({ triage: 0, triageUnread: 0, agentUpdate: 0, agentUpdateUnread: 0 })
        : this.kernel.proseTree.countInboxCandidateDocuments(principal.workspaceId, docQueryBase),
      this.kernel.object.listThreadBindings(principal.workspaceId),
      commentPushdown.isEmpty
        ? Promise.resolve({ total: 0, unread: 0 })
        : this.kernel.object.countInboxCommentReplies(principal.workspaceId, commentFilterBase),
    ]);

    const pendingItemsById = new Map<string, InboxFeedItem>();
    const seenCursorTokens = new Set<string>();
    if (parsedCursor) seenCursorTokens.add(encodeCursorValue(parsedCursor));

    const visibleDocsById = new Map<string, DocumentSummary>();
    let threadItems: InboxFeedItem[] = [];
    let threadItemsLoaded = false;
    let currentCursor: InboxFeedCursor | null = parsedCursor;
    let collected: InboxFeedItem[] = [];
    let hasMore = false;
    let hasMoreAfterScanCap = false;
    let resumeCursor: InboxFeedCursor | null = null;

    for (let pageIdx = 0; pageIdx < MAX_INBOX_FEED_SCAN_PAGES; pageIdx += 1) {
      const { triageDocs, agentDocs, rawCommentReplies } = await this.fetchRawFeedPage({
        workspaceId: principal.workspaceId,
        docPushdownEmpty: docPushdown.isEmpty,
        commentPushdownEmpty: commentPushdown.isEmpty,
        needTriage,
        needAgentUpdate,
        needCommentReply,
        docQueryBase,
        commentFilterBase,
        currentCursor,
        pageFetchLimit,
      });

      const pageVisibleDocs = filterAccessibleDocsMap(principal, allSpaces, [triageDocs, agentDocs]);
      for (const [docId, doc] of pageVisibleDocs) {
        if (!visibleDocsById.has(docId)) visibleDocsById.set(docId, doc);
      }
      if (!threadItemsLoaded) {
        threadItems = await this.collectThreadWaitingItems(
          principal,
          bindings,
          visibleDocsById,
          allSpaces,
          query.includeRead,
        );
        threadItemsLoaded = true;
      }

      const triageItems = needTriage
        ? toTriageFeedItems(triageDocs.filter((d) => pageVisibleDocs.has(d.id)), query.includeRead, nowMs)
        : [];
      const agentItems = needAgentUpdate
        ? toAgentUpdateFeedItems(agentDocs.filter((d) => pageVisibleDocs.has(d.id)), query.includeRead)
        : [];
      const commentItems = needCommentReply ? [...rawCommentReplies].sort(compareFeedItemsDesc) : [];
      const streams = selectStreamsForFeedQuery({
        kind: query.kind,
        triageItems,
        agentItems,
        threadItems,
        commentItems,
        includeThreadItems: pageIdx === 0,
      });

      for (const stream of streams) {
        for (const item of stream) {
          if (parsedCursor && !isAfterCursor(item, parsedCursor)) continue;
          if (!pendingItemsById.has(item.id)) pendingItemsById.set(item.id, item);
        }
      }

      const rawBoundaries = collectExhaustedRawBoundaries({
        pageFetchLimit,
        needTriage,
        needAgentUpdate,
        needCommentReply,
        triageDocs,
        agentDocs,
        rawCommentReplies,
      });
      const step = evaluateBoundedScanStep({
        pendingItemsById,
        rawBoundaries,
        limit: query.limit,
        currentCursor,
        seenCursorTokens,
        isLastScanPage: pageIdx === MAX_INBOX_FEED_SCAN_PAGES - 1,
      });
      if (step.done) {
        collected = step.collected;
        hasMore = step.hasMore;
        hasMoreAfterScanCap = step.hasMoreAfterScanCap;
        resumeCursor = step.resumeCursor;
        break;
      }
      seenCursorTokens.add(step.nextToken);
      currentCursor = step.nextCursor;
    }

    const counts = buildInboxFeedCounts({ docCounts, commentCounts, threadItems, nowMs });
    const nextCursor = hasMore && resumeCursor ? encodeCursorValue(resumeCursor) : null;
    return {
      items: collected,
      nextCursor,
      counts,
      ...(hasMoreAfterScanCap ? { hasMoreAfterScanCap: true } : {}),
    };
  }
}

function selectStreamsForFeedQuery(params: {
  readonly kind: ParsedInboxFeedQuery["kind"];
  readonly triageItems: readonly InboxFeedItem[];
  readonly agentItems: readonly InboxFeedItem[];
  readonly threadItems: readonly InboxFeedItem[];
  readonly commentItems: readonly InboxFeedItem[];
  readonly includeThreadItems: boolean;
}): readonly (readonly InboxFeedItem[])[] {
  const { kind, triageItems, agentItems, threadItems, commentItems, includeThreadItems } = params;
  if (!kind) {
    return [triageItems, agentItems, includeThreadItems ? threadItems : [], commentItems];
  }
  switch (kind) {
    case INBOX_FEED_KINDS.byKey.Triage:
      return [triageItems];
    case INBOX_FEED_KINDS.byKey.AgentUpdate:
      return [agentItems];
    case INBOX_FEED_KINDS.byKey.ThreadWaiting:
      return [threadItems];
    case INBOX_FEED_KINDS.byKey.CommentReply:
      return [commentItems];
  }
}

function collectExhaustedRawBoundaries(params: {
  readonly pageFetchLimit: number;
  readonly needTriage: boolean;
  readonly needAgentUpdate: boolean;
  readonly needCommentReply: boolean;
  readonly triageDocs: readonly DocumentSummary[];
  readonly agentDocs: readonly DocumentSummary[];
  readonly rawCommentReplies: readonly InboxFeedItem[];
}): InboxFeedCursor[] {
  const boundaries: InboxFeedCursor[] = [];
  if (params.needTriage && params.triageDocs.length >= params.pageFetchLimit) {
    const lastRaw = params.triageDocs.at(-1);
    if (lastRaw) boundaries.push({ updatedAt: lastRaw.updatedAt, entityKey: `triage:${lastRaw.id}` });
  }
  if (params.needAgentUpdate && params.agentDocs.length >= params.pageFetchLimit) {
    const lastRaw = params.agentDocs.at(-1);
    if (lastRaw) boundaries.push({ updatedAt: lastRaw.updatedAt, entityKey: `agent_update:${lastRaw.id}` });
  }
  if (params.needCommentReply && params.rawCommentReplies.length >= params.pageFetchLimit) {
    const lastRaw = params.rawCommentReplies.at(-1);
    if (lastRaw) boundaries.push({ updatedAt: lastRaw.updatedAt, entityKey: lastRaw.id });
  }
  return boundaries;
}

function evaluateBoundedScanStep(params: {
  readonly pendingItemsById: ReadonlyMap<string, InboxFeedItem>;
  readonly rawBoundaries: InboxFeedCursor[];
  readonly limit: number;
  readonly currentCursor: InboxFeedCursor | null;
  readonly seenCursorTokens: ReadonlySet<string>;
  readonly isLastScanPage: boolean;
}):
  | {
      readonly done: true;
      readonly collected: InboxFeedItem[];
      readonly hasMore: boolean;
      readonly hasMoreAfterScanCap: boolean;
      readonly resumeCursor: InboxFeedCursor | null;
    }
  | {
      readonly done: false;
      readonly nextCursor: InboxFeedCursor;
      readonly nextToken: string;
    } {
  const allPendingSorted = [...params.pendingItemsById.values()].sort(compareFeedItemsDesc);
  if (params.rawBoundaries.length === 0) {
    const collected = allPendingSorted.slice(0, params.limit);
    const hasMore = allPendingSorted.length > params.limit;
    const lastItem = collected.at(-1);
    return {
      done: true,
      collected,
      hasMore,
      hasMoreAfterScanCap: false,
      resumeCursor: hasMore && lastItem ? { updatedAt: lastItem.updatedAt, entityKey: lastItem.id } : null,
    };
  }

  // Never emit slow-stream items older than the newest un-scanned raw boundary; doing so
  // causes out-of-order pages and cross-page duplicates when earlier streams are filtered.
  params.rawBoundaries.sort(compareCursorsDesc);
  const safeWatermark = params.rawBoundaries[0];
  if (!safeWatermark) {
    const collected = allPendingSorted.slice(0, params.limit);
    const hasMore = allPendingSorted.length > params.limit;
    const lastItem = collected.at(-1);
    return {
      done: true,
      collected,
      hasMore,
      hasMoreAfterScanCap: false,
      resumeCursor: hasMore && lastItem ? { updatedAt: lastItem.updatedAt, entityKey: lastItem.id } : null,
    };
  }

  const safeEligible = allPendingSorted.filter(
    (item) => compareCursorsDesc({ updatedAt: item.updatedAt, entityKey: item.id }, safeWatermark) <= 0,
  );
  if (safeEligible.length >= params.limit) {
    const collected = safeEligible.slice(0, params.limit);
    const lastItem = collected.at(-1);
    return {
      done: true,
      collected,
      hasMore: true,
      hasMoreAfterScanCap: false,
      resumeCursor: lastItem ? { updatedAt: lastItem.updatedAt, entityKey: lastItem.id } : null,
    };
  }

  const nextToken = encodeCursorValue(safeWatermark);
  const didAdvance = !params.currentCursor || compareCursorsDesc(safeWatermark, params.currentCursor) > 0;
  if (!didAdvance || params.seenCursorTokens.has(nextToken)) {
    return { done: true, collected: safeEligible, hasMore: false, hasMoreAfterScanCap: false, resumeCursor: null };
  }
  if (params.isLastScanPage) {
    return {
      done: true,
      collected: safeEligible,
      hasMore: true,
      hasMoreAfterScanCap: true,
      resumeCursor: safeWatermark,
    };
  }
  return { done: false, nextCursor: safeWatermark, nextToken };
}

function buildInboxFeedCounts(params: {
  readonly docCounts: {
    readonly triage: number;
    readonly triageUnread: number;
    readonly agentUpdate: number;
    readonly agentUpdateUnread: number;
  };
  readonly commentCounts: { readonly total: number; readonly unread: number };
  readonly threadItems: readonly InboxFeedItem[];
  readonly nowMs: number;
}): InboxFeedCounts {
  const { docCounts, commentCounts, threadItems, nowMs } = params;
  const unreadThreadCount = threadItems.filter((item) => !item.isRead).length;
  const actionableEntries: InboxActionableEntry[] = threadItems.map((item) => ({
    key: item.id,
    kind: "decision" as const,
    needsAction: !item.isRead,
    running:
      item.kind === INBOX_FEED_KINDS.byKey.ThreadWaiting &&
      item.status === ADE_THREAD_STATUSES.byKey.Running &&
      !(item.pendingApproval && !item.pendingApproval.decision),
  }));
  const threadActionSummary = computeInboxActionCount(actionableEntries, nowMs);
  return {
    total: docCounts.triage + docCounts.agentUpdate + threadItems.length + commentCounts.total,
    unread: docCounts.triageUnread + docCounts.agentUpdateUnread + unreadThreadCount + commentCounts.unread,
    triage: docCounts.triage,
    agent_update: docCounts.agentUpdate,
    thread_waiting: threadItems.length,
    comment_reply: commentCounts.total,
    actionableCount: docCounts.triageUnread + threadActionSummary.actionableCount,
    commentUnread: commentCounts.unread,
  };
}
