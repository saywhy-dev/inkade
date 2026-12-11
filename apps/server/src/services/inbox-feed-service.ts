import {
  asDocumentId, asTaskId, evaluateScopeAccess, InkadeError, isInboxArchivedDocument,
  isInboxSnoozeActive, resolveInboxSpaceId, type AdeThreadBinding, type DocumentId,
  type DocumentSummary, type EntityType, type InboxFeedCounts, type InboxFeedItem,
  type InboxFeedResponse, type ParsedInboxFeedQuery, type Space, type SpaceId, type TaskRecord,
} from "@inkade/core";
import type {
  DocumentRepo, EntityCommentRepo, EntityTagRepo, SpaceRepo, TaskRepo, ThreadBindingRepo,
} from "@inkade/db";
import type { Principal } from "../types.ts";
import { buildEntityScopePushdown, buildScopeFilter, getAllWorkspaceSpaces } from "./scope-guard.ts";

interface InboxFeedCursor {
  readonly updatedAt: string;
  readonly entityKey: string;
  readonly offset: number;
}

const DEFAULT_INBOX_SQL_WINDOW = 200;
const MAX_INBOX_SQL_WINDOW = 450;

function encodeCursor(item: InboxFeedItem, nextOffset: number): string {
  const payload = JSON.stringify({ updatedAt: item.updatedAt, entityKey: item.id, offset: nextOffset });
  return Buffer.from(payload, "utf8").toString("base64url");
}

function decodeCursor(raw: string): InboxFeedCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const candidate = parsed as Partial<InboxFeedCursor>;
      if (typeof candidate.updatedAt === "string" && typeof candidate.entityKey === "string") {
        const offset = typeof candidate.offset === "number" && Number.isInteger(candidate.offset) && candidate.offset >= 0 ? candidate.offset : 0;
        return { updatedAt: candidate.updatedAt, entityKey: candidate.entityKey, offset };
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

function isBindingWaiting(binding: AdeThreadBinding): boolean {
  return binding.status === "waiting_input" || Boolean(binding.pendingApproval && !binding.pendingApproval.decision);
}

function computeSqlWindowSize(requestedLimit: number, cursorOffset: number): number {
  return Math.min(MAX_INBOX_SQL_WINDOW, cursorOffset + requestedLimit + DEFAULT_INBOX_SQL_WINDOW);
}

function resolveWaitingTargetScopeEntityType(entityType: EntityType): EntityType {
  return entityType === "outline_node" ? "document" : entityType;
}

function buildDocumentInboxItems(
  docs: Iterable<DocumentSummary>,
  inboxSpaceId: string | undefined,
  includeRead: boolean,
  nowMs: number,
): InboxFeedItem[] {
  const items: InboxFeedItem[] = [];
  for (const doc of docs) {
    const inInboxOrClip = (inboxSpaceId !== undefined && doc.spaceId === inboxSpaceId) || doc.kind === "clip" || doc.triage?.markedUnread === true;
    if (inInboxOrClip) {
      const archivedOrSnoozed = isInboxArchivedDocument(doc) || isInboxSnoozeActive(doc.triage?.snoozedUntil, nowMs);
      if (!archivedOrSnoozed || includeRead) {
        items.push({
          kind: "triage", id: `triage:${doc.id}`, documentId: doc.id, spaceId: doc.spaceId,
          documentKind: doc.kind, title: doc.title, updatedAt: doc.updatedAt, isRead: archivedOrSnoozed, document: doc,
        });
      }
    }
    if (doc.unreadAgentUpdate || (includeRead && doc.lastEditedByType === "agent")) {
      items.push({
        kind: "agent_update", id: `agent_update:${doc.id}`, documentId: doc.id, spaceId: doc.spaceId,
        documentKind: doc.kind, title: doc.title, updatedAt: doc.updatedAt, isRead: !doc.unreadAgentUpdate, document: doc,
      });
    }
  }
  items.sort(compareFeedItemsDesc);
  return items;
}

function computeInboxFeedCounts(itemsByKind: {
  readonly docItems: readonly InboxFeedItem[];
  readonly threadItems: readonly InboxFeedItem[];
  readonly commentItems: readonly InboxFeedItem[];
}): InboxFeedCounts {
  let triage = 0;
  let agentUpdate = 0;
  let unread = 0;
  for (const item of itemsByKind.docItems) {
    if (item.kind === "triage") triage += 1;
    else if (item.kind === "agent_update") agentUpdate += 1;
    if (!item.isRead) unread += 1;
  }
  for (const item of itemsByKind.threadItems) if (!item.isRead) unread += 1;
  for (const item of itemsByKind.commentItems) if (!item.isRead) unread += 1;
  const threadWaiting = itemsByKind.threadItems.length;
  const commentReply = itemsByKind.commentItems.length;
  return {
    total: triage + agentUpdate + threadWaiting + commentReply,
    unread,
    triage,
    agent_update: agentUpdate,
    thread_waiting: threadWaiting,
    comment_reply: commentReply,
  };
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

export class InboxFeedService {
  constructor(
    private readonly spaceRepo: SpaceRepo,
    private readonly documentRepo: DocumentRepo,
    private readonly threadBindingRepo: ThreadBindingRepo,
    private readonly entityCommentRepo: EntityCommentRepo,
    private readonly taskRepo?: TaskRepo,
    private readonly entityTagRepo?: EntityTagRepo,
  ) {}

  private async resolveWaitingBindingMeta(
    principal: Principal,
    binding: AdeThreadBinding,
    visibleDocsById: ReadonlyMap<string, DocumentSummary>,
    extraDocsById: ReadonlyMap<string, DocumentSummary | null>,
    tasksById: ReadonlyMap<string, TaskRecord | null>,
    allSpaces: readonly Space[],
  ): Promise<{ readonly spaceId: SpaceId; readonly targetTitle: string } | null> {
    const { entityType, entityId } = binding.target;
    let spaceId: SpaceId | null = binding.spaceId ?? null;
    let tags: readonly string[] = [];
    let targetTitle = binding.title;

    if (entityType === "document") {
      const doc = visibleDocsById.get(entityId) ?? extraDocsById.get(entityId) ?? null;
      if (!doc || doc.trashedAt !== null || doc.visibility === "system_hidden") return null;
      spaceId = doc.spaceId;
      tags = doc.tags;
      targetTitle = doc.title;
    } else if (entityType === "task") {
      const task = tasksById.get(entityId) ?? null;
      if (!task || task.trashedAt !== null) return null;
      spaceId = task.spaceId;
      tags = task.tags;
      targetTitle = task.title;
    } else if (this.entityTagRepo) {
      tags = await this.entityTagRepo.listTagsForEntity(principal.workspaceId, entityType, entityId);
    }

    const allowed = evaluateScopeAccess(
      principal.scope, "read", { entityType: resolveWaitingTargetScopeEntityType(entityType), spaceId, tags }, allSpaces,
    ).allowed;
    return allowed && spaceId ? { spaceId, targetTitle } : null;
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

    const missingDocIds = new Set<DocumentId>();
    const missingTaskIds = new Set<string>();
    for (const binding of eligible) {
      if (binding.target.entityType === "document" && !visibleDocsById.has(binding.target.entityId)) {
        missingDocIds.add(asDocumentId(binding.target.entityId));
      } else if (binding.target.entityType === "task" && this.taskRepo) {
        missingTaskIds.add(binding.target.entityId);
      }
    }

    const extraDocsById = new Map<string, DocumentSummary | null>();
    const tasksById = new Map<string, TaskRecord | null>();
    await Promise.all([
      ...[...missingDocIds].map(async (docId) => extraDocsById.set(docId, await this.documentRepo.getDocumentById(principal.workspaceId, docId))),
      ...[...missingTaskIds].map(async (taskId) => {
        if (this.taskRepo) tasksById.set(taskId, await this.taskRepo.getTaskById(principal.workspaceId, asTaskId(taskId)));
      }),
    ]);

    const items: InboxFeedItem[] = [];
    for (const binding of eligible) {
      const meta = await this.resolveWaitingBindingMeta(principal, binding, visibleDocsById, extraDocsById, tasksById, allSpaces);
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
    const allSpaces = await getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      return {
        items: [], nextCursor: null,
        counts: { total: 0, unread: 0, triage: 0, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
      };
    }

    const parsedCursor = query.cursor ? decodeCursor(query.cursor) : null;
    const sqlWindow = computeSqlWindowSize(query.limit, parsedCursor?.offset ?? 0);
    const inboxSpaceId = resolveInboxSpaceId(allSpaces);
    const docPushdown = buildEntityScopePushdown(principal, allSpaces, "document");

    const [docs, bindings, rawCommentReplies] = await Promise.all([
      docPushdown.isEmpty
        ? Promise.resolve([] as readonly DocumentSummary[])
        : this.documentRepo.listInboxCandidateDocuments(principal.workspaceId, {
            inboxSpaceId,
            spaceIds: docPushdown.filter.spaceIds,
            allowedEntityTypes: docPushdown.filter.allowedEntityTypes,
            tagAllowlist: docPushdown.filter.tagAllowlist,
            includeRead: query.includeRead,
            limit: sqlWindow,
          }),
      this.threadBindingRepo.listThreadBindings(principal.workspaceId),
      this.entityCommentRepo.listInboxCommentReplies(principal.workspaceId, {
        spaceIds: filter.spaceIds,
        allowedEntityTypes: filter.allowedEntityTypes,
        tagAllowlist: filter.tagAllowlist,
        limit: sqlWindow,
      }),
    ]);

    const visibleDocsById = new Map<string, DocumentSummary>();
    for (const doc of docs) {
      if (evaluateScopeAccess(principal.scope, "read", { entityType: "document", spaceId: doc.spaceId, tags: doc.tags }, allSpaces).allowed) {
        visibleDocsById.set(doc.id, doc);
      }
    }

    const docItems = buildDocumentInboxItems(visibleDocsById.values(), inboxSpaceId, query.includeRead, Date.now());
    const threadItems = await this.collectThreadWaitingItems(principal, bindings, visibleDocsById, allSpaces, query.includeRead);
    const commentItems = rawCommentReplies.filter((reply) => query.includeRead || !reply.isRead).sort(compareFeedItemsDesc);

    const counts = computeInboxFeedCounts({ docItems, threadItems, commentItems });
    const streams = query.kind
      ? [
          query.kind === "thread_waiting"
            ? threadItems
            : query.kind === "comment_reply"
              ? commentItems
              : docItems.filter((item) => item.kind === query.kind),
        ]
      : [docItems, threadItems, commentItems];

    const { items, hasMore } = mergeSortedStreamsPage(streams, parsedCursor, query.limit);
    const lastItem = items.at(-1);
    const nextOffset = (parsedCursor?.offset ?? 0) + items.length;
    return { items, nextCursor: hasMore && lastItem ? encodeCursor(lastItem, nextOffset) : null, counts };
  }
}
