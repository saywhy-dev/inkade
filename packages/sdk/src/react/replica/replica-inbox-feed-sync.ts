import type {
  DocumentSummary,
  InboxFeedItem,
  InboxFeedQuery,
  InboxFeedResponse,
  InboxFeedTriageItem,
  SpaceId,
} from "@inkade/core";
import {
  ACTOR_TYPES,
  INBOX_FEED_KINDS,
  isInboxArchivedDocument,
  isInboxEligibleDocument,
  isInboxSnoozeActive,
  isPlainRecord,
  isSystemInternalDocument,
  resolveInboxSpaceId,
} from "@inkade/core/pure";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { readReplicaDocuments, readReplicaSpaces } from "./replica-readers.ts";

function isInboxFeedResponse(value: unknown): value is InboxFeedResponse {
  return isPlainRecord(value) && Array.isArray(value.items);
}

function isInfiniteInboxFeedData(value: unknown): value is InfiniteData<InboxFeedResponse> {
  return isPlainRecord(value) && Array.isArray(value.pages) && Array.isArray(value.pageParams);
}

function hasInboxSummaryChanged(prev: DocumentSummary, next: DocumentSummary): boolean {
  if (
    prev.version !== next.version ||
    prev.updatedAt !== next.updatedAt ||
    prev.title !== next.title ||
    prev.spaceId !== next.spaceId ||
    prev.trashedAt !== next.trashedAt ||
    prev.unreadAgentUpdate !== next.unreadAgentUpdate ||
    prev.pinned !== next.pinned
  ) {
    return true;
  }
  const prevTriage = prev.triage;
  const nextTriage = next.triage;
  return (
    Boolean(prevTriage?.archived) !== Boolean(nextTriage?.archived) ||
    (prevTriage?.snoozedUntil ?? null) !== (nextTriage?.snoozedUntil ?? null) ||
    Boolean(prevTriage?.markedUnread) !== Boolean(nextTriage?.markedUnread) ||
    (prevTriage?.noteMarkdown ?? null) !== (nextTriage?.noteMarkdown ?? null)
  );
}

function toTriageFeedItem(doc: DocumentSummary, nowMs: number): InboxFeedTriageItem {
  const archivedOrSnoozed =
    isInboxArchivedDocument(doc) || isInboxSnoozeActive(doc.triage?.snoozedUntil, nowMs);
  return {
    kind: "triage",
    id: `triage:${doc.id}`,
    documentId: doc.id,
    spaceId: doc.spaceId,
    documentKind: doc.kind,
    title: doc.title,
    updatedAt: doc.updatedAt,
    isRead: archivedOrSnoozed,
    document: doc,
  };
}

function patchFeedPageFromReplica(params: {
  readonly page: InboxFeedResponse;
  readonly docsById: ReadonlyMap<string, DocumentSummary>;
  readonly prependItems: readonly InboxFeedTriageItem[];
  readonly filter: InboxFeedQuery;
  readonly preserveExistingOnline: boolean;
  readonly nowMs: number;
  readonly deletedDocumentIds?: ReadonlySet<string> | undefined;
  readonly replaceDocumentIds?: ReadonlySet<string> | undefined;
}): { readonly changed: boolean; readonly page: InboxFeedResponse } {
  const {
    page,
    docsById,
    prependItems,
    filter,
    preserveExistingOnline,
    nowMs,
    deletedDocumentIds,
    replaceDocumentIds,
  } = params;
  let changed = prependItems.length > 0;
  const nextItems: InboxFeedItem[] = prependItems.length > 0 ? [...prependItems] : [];

  for (const item of page.items) {
    if (item.kind !== INBOX_FEED_KINDS.byKey.Triage && item.kind !== INBOX_FEED_KINDS.byKey.AgentUpdate) {
      nextItems.push(item);
      continue;
    }
    if (deletedDocumentIds?.has(item.documentId)) {
      changed = true;
      continue;
    }
    const replicaDoc = docsById.get(item.documentId);
    if (!replicaDoc) {
      nextItems.push(item);
      continue;
    }
    if (preserveExistingOnline && !replaceDocumentIds?.has(item.documentId)) {
      const isNewer =
        replicaDoc.version > item.document.version ||
        (replicaDoc.version === item.document.version &&
          replicaDoc.updatedAt > item.document.updatedAt);
      if (!isNewer) {
        nextItems.push(item);
        continue;
      }
    }
    if (!hasInboxSummaryChanged(item.document, replicaDoc)) {
      nextItems.push(item);
      continue;
    }

    changed = true;
    if (replicaDoc.trashedAt !== null || isSystemInternalDocument(replicaDoc)) {
      continue;
    }
    if (item.kind === INBOX_FEED_KINDS.byKey.Triage) {
      const archivedOrSnoozed =
        isInboxArchivedDocument(replicaDoc) || isInboxSnoozeActive(replicaDoc.triage?.snoozedUntil, nowMs);
      if (archivedOrSnoozed && filter.includeRead === false) continue;
      nextItems.push({
        ...item,
        title: replicaDoc.title,
        spaceId: replicaDoc.spaceId,
        updatedAt: replicaDoc.updatedAt,
        isRead: archivedOrSnoozed,
        document: replicaDoc,
      });
      continue;
    }
    if (!replicaDoc.unreadAgentUpdate && filter.includeRead === false && replicaDoc.lastEditedByType !== ACTOR_TYPES.byKey.Agent) {
      continue;
    }
    nextItems.push({
      ...item,
      title: replicaDoc.title,
      spaceId: replicaDoc.spaceId,
      updatedAt: replicaDoc.updatedAt,
      isRead: !replicaDoc.unreadAgentUpdate,
      document: replicaDoc,
    });
  }

  return changed ? { changed: true, page: { ...page, items: nextItems } } : { changed: false, page };
}

function collectMissingActiveTriageItems(params: {
  readonly allDocs: readonly DocumentSummary[];
  readonly pages: readonly InboxFeedResponse[];
  readonly inboxSpaceId: SpaceId | undefined;
  readonly filter: InboxFeedQuery;
  readonly nowMs: number;
}): readonly InboxFeedTriageItem[] {
  const { allDocs, pages, inboxSpaceId, filter, nowMs } = params;
  if (filter.kind !== undefined && filter.kind !== INBOX_FEED_KINDS.byKey.Triage) return [];
  const seenTriageIds = new Set<string>();
  let oldestLoadedUpdatedAt: string | null = null;
  for (const page of pages) {
    for (const item of page.items) {
      if (item.kind === INBOX_FEED_KINDS.byKey.Triage) seenTriageIds.add(item.documentId);
      if (oldestLoadedUpdatedAt === null || item.updatedAt < oldestLoadedUpdatedAt) {
        oldestLoadedUpdatedAt = item.updatedAt;
      }
    }
  }
  const hasMorePages = (pages[pages.length - 1]?.nextCursor ?? null) !== null;
  const added: InboxFeedTriageItem[] = [];
  for (const doc of allDocs) {
    if (seenTriageIds.has(doc.id)) continue;
    if (!isInboxEligibleDocument(doc, inboxSpaceId, nowMs)) continue;
    if (hasMorePages && oldestLoadedUpdatedAt !== null && doc.updatedAt < oldestLoadedUpdatedAt) {
      continue;
    }
    added.push(toTriageFeedItem(doc, nowMs));
  }
  return added;
}

/**
 * Projects replica document changes into mounted/cached `["inkade", "inbox-feed", ...]` queries
 * (both single-page and infinite-scroll feeds) without clobbering newer online server responses.
 */
export async function syncInboxFeedCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options?: {
    readonly online?: boolean | undefined;
    readonly activeOnly?: boolean | undefined;
    readonly deletedDocumentIds?: ReadonlySet<string> | undefined;
    readonly replaceDocumentIds?: ReadonlySet<string> | undefined;
  },
): Promise<void> {
  const cachedQueries = queryClient
    .getQueryCache()
    .findAll({
      queryKey: inkadeQueryKeys.inboxFeedPrefix(),
      type: options?.activeOnly ? "active" : "all",
    })
    .filter((q) => q.state.data !== undefined);
  if (cachedQueries.length === 0) return;

  const preserveExistingOnline = options?.online === true;
  const setDataOpts = options?.online === false ? { updatedAt: 0 } : undefined;
  const [allDocs, spaces] = await Promise.all([
    readReplicaDocuments(replicaStore, { includeTrashed: true }),
    readReplicaSpaces(replicaStore),
  ]);
  const docsById = new Map<string, DocumentSummary>(allDocs.map((doc) => [doc.id, doc]));
  const inboxSpaceId = resolveInboxSpaceId(spaces);
  const nowMs = Date.now();

  for (const query of cachedQueries) {
    const filter = isPlainRecord(query.queryKey[2]) ? (query.queryKey[2] as InboxFeedQuery) : {};
    if (isInfiniteInboxFeedData(query.state.data)) {
      const prependItems = preserveExistingOnline
        ? []
        : collectMissingActiveTriageItems({
            allDocs,
            pages: query.state.data.pages,
            inboxSpaceId,
            filter,
            nowMs,
          });
      let anyPageChanged = false;
      const nextPages = query.state.data.pages.map((page, idx) => {
        const patched = patchFeedPageFromReplica({
          page,
          docsById,
          prependItems: idx === 0 ? prependItems : [],
          filter,
          preserveExistingOnline,
          nowMs,
          deletedDocumentIds: options?.deletedDocumentIds,
          replaceDocumentIds: options?.replaceDocumentIds,
        });
        if (patched.changed) anyPageChanged = true;
        return patched.page;
      });
      if (anyPageChanged) {
        queryClient.setQueryData(
          query.queryKey,
          { ...query.state.data, pages: nextPages },
          setDataOpts,
        );
      }
      continue;
    }

    if (isInboxFeedResponse(query.state.data)) {
      const prependItems = preserveExistingOnline
        ? []
        : collectMissingActiveTriageItems({
            allDocs,
            pages: [query.state.data],
            inboxSpaceId,
            filter,
            nowMs,
          });
      const patched = patchFeedPageFromReplica({
        page: query.state.data,
        docsById,
        prependItems,
        filter,
        preserveExistingOnline,
        nowMs,
        deletedDocumentIds: options?.deletedDocumentIds,
        replaceDocumentIds: options?.replaceDocumentIds,
      });
      if (patched.changed) {
        queryClient.setQueryData(query.queryKey, patched.page, setDataOpts);
      }
    }
  }
}
