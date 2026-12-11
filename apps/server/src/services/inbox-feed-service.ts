import {
  InkadeError,
  evaluateScopeAccess,
  isInboxArchivedDocument,
  isInboxSnoozeActive,
  resolveInboxSpaceId,
  type AdeThreadBinding,
  type DocumentSummary,
  type InboxFeedCounts,
  type InboxFeedItem,
  type InboxFeedResponse,
  type ParsedInboxFeedQuery,
} from "@inkade/core";
import type {
  DocumentRepo,
  RevisionLinkRepo,
  SpaceRepo,
  ThreadBindingRepo,
} from "@inkade/db";
import type { Principal } from "../types.ts";
import { buildScopeFilter, getAllWorkspaceSpaces } from "./scope-guard.ts";

interface InboxFeedCursor {
  readonly updatedAt: string;
  readonly id: string;
}

function encodeCursor(item: InboxFeedItem): string {
  const payload = JSON.stringify({ updatedAt: item.updatedAt, id: item.id });
  return Buffer.from(payload, "utf8").toString("base64url");
}

function decodeCursor(raw: string): InboxFeedCursor {
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(decoded);
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as InboxFeedCursor).updatedAt === "string" &&
      typeof (parsed as InboxFeedCursor).id === "string"
    ) {
      return parsed as InboxFeedCursor;
    }
  } catch (error) {
    if (error instanceof Error) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid inbox feed cursor");
    }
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
  return item.id < cursor.id;
}

function isBindingWaiting(binding: AdeThreadBinding): boolean {
  if (binding.status === "waiting_input") return true;
  return Boolean(binding.pendingApproval && !binding.pendingApproval.decision);
}

function collectDocumentInboxItems(
  docs: Iterable<DocumentSummary>,
  inboxSpaceId: string | undefined,
  includeRead: boolean,
  nowMs: number,
  collected: InboxFeedItem[],
): void {
  for (const doc of docs) {
    const inInboxOrClip =
      (inboxSpaceId !== undefined && doc.spaceId === inboxSpaceId) ||
      doc.kind === "clip" ||
      doc.triage?.markedUnread === true;
    if (inInboxOrClip) {
      const archivedOrSnoozed =
        isInboxArchivedDocument(doc) || isInboxSnoozeActive(doc.triage?.snoozedUntil, nowMs);
      if (!archivedOrSnoozed || includeRead) {
        collected.push({
          kind: "triage",
          id: `triage:${doc.id}`,
          documentId: doc.id,
          spaceId: doc.spaceId,
          documentKind: doc.kind,
          title: doc.title,
          updatedAt: doc.updatedAt,
          isRead: archivedOrSnoozed,
          document: doc,
        });
      }
    }

    const isAgentUpdate = doc.unreadAgentUpdate || (includeRead && doc.lastEditedByType === "agent");
    if (isAgentUpdate) {
      collected.push({
        kind: "agent_update",
        id: `agent_update:${doc.id}`,
        documentId: doc.id,
        spaceId: doc.spaceId,
        documentKind: doc.kind,
        title: doc.title,
        updatedAt: doc.updatedAt,
        isRead: !doc.unreadAgentUpdate,
        document: doc,
      });
    }
  }
}

function collectThreadWaitingItems(
  bindings: readonly AdeThreadBinding[],
  visibleDocsById: ReadonlyMap<string, DocumentSummary>,
  includeRead: boolean,
  collected: InboxFeedItem[],
): void {
  for (const binding of bindings) {
    const parentDoc = visibleDocsById.get(binding.documentId);
    if (!parentDoc) continue;
    const waiting = isBindingWaiting(binding);
    const decidedRecently = Boolean(binding.pendingApproval?.decision);
    if (!waiting && !(includeRead && decidedRecently)) continue;
    collected.push({
      kind: "thread_waiting",
      id: `thread_waiting:${binding.id}`,
      bindingId: binding.id,
      documentId: parentDoc.id,
      spaceId: parentDoc.spaceId,
      documentTitle: parentDoc.title,
      documentKind: parentDoc.kind,
      title: binding.title,
      adeKind: binding.adeKind,
      status: binding.status,
      lastSummary: binding.lastSummary,
      pendingApproval: binding.pendingApproval ?? null,
      updatedAt: binding.lastSyncedAt,
      isRead: !waiting,
      binding,
    });
  }
}

function computeInboxFeedCounts(collected: readonly InboxFeedItem[]): InboxFeedCounts {
  return {
    total: collected.length,
    unread: collected.filter((item) => !item.isRead).length,
    triage: collected.filter((item) => item.kind === "triage").length,
    agent_update: collected.filter((item) => item.kind === "agent_update").length,
    thread_waiting: collected.filter((item) => item.kind === "thread_waiting").length,
    highlight_reply: collected.filter((item) => item.kind === "highlight_reply").length,
  };
}

export class InboxFeedService {
  constructor(
    private readonly spaceRepo: SpaceRepo,
    private readonly documentRepo: DocumentRepo,
    private readonly threadBindingRepo: ThreadBindingRepo,
    private readonly revisionLinkRepo: RevisionLinkRepo,
  ) {}

  async getInboxFeed(
    principal: Principal,
    query: ParsedInboxFeedQuery,
  ): Promise<InboxFeedResponse> {
    const allSpaces = await getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      return {
        items: [],
        nextCursor: null,
        counts: { total: 0, unread: 0, triage: 0, agent_update: 0, thread_waiting: 0, highlight_reply: 0 },
      };
    }

    const inboxSpaceId = resolveInboxSpaceId(allSpaces);
    const [docs, bindings, highlightReplies] = await Promise.all([
      this.documentRepo.listInboxCandidateDocuments(principal.workspaceId, {
        inboxSpaceId,
        spaceIds: filter.spaceIds,
        allowedKinds: filter.allowedKinds,
        tagAllowlist: filter.tagAllowlist,
        includeRead: query.includeRead,
      }),
      this.threadBindingRepo.listThreadBindings(principal.workspaceId),
      this.revisionLinkRepo.listInboxHighlightReplies(principal.workspaceId, {
        spaceIds: filter.spaceIds,
        allowedKinds: filter.allowedKinds,
        tagAllowlist: filter.tagAllowlist,
        // Generous ceiling so multi-page cursor pagination does not truncate older highlight replies.
        limit: Math.max(1000, query.limit * 10),
      }),
    ]);

    const visibleDocsById = new Map<string, DocumentSummary>();
    for (const doc of docs) {
      if (
        evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
          allSpaces,
        ).allowed
      ) {
        visibleDocsById.set(doc.id, doc);
      }
    }

    const collected: InboxFeedItem[] = [];
    collectDocumentInboxItems(visibleDocsById.values(), inboxSpaceId, query.includeRead, Date.now(), collected);
    collectThreadWaitingItems(bindings, visibleDocsById, query.includeRead, collected);
    for (const reply of highlightReplies) {
      if (reply.isRead && !query.includeRead) continue;
      collected.push(reply);
    }

    const counts = computeInboxFeedCounts(collected);
    const filteredByKind = query.kind ? collected.filter((item) => item.kind === query.kind) : collected;
    filteredByKind.sort(compareFeedItemsDesc);

    const parsedCursor = query.cursor ? decodeCursor(query.cursor) : null;
    const afterCursor = parsedCursor
      ? filteredByKind.filter((item) => isAfterCursor(item, parsedCursor))
      : filteredByKind;

    const slice = afterCursor.slice(0, query.limit);
    const hasMore = afterCursor.length > slice.length;
    const lastItem = slice.at(-1);

    return {
      items: slice,
      nextCursor: hasMore && lastItem ? encodeCursor(lastItem) : null,
      counts,
    };
  }
}
