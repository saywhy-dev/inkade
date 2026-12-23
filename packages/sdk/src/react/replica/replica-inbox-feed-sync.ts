import type {
  DocumentSummary,
  InboxFeedCounts,
  InboxFeedItem,
  InboxFeedQuery,
  InboxFeedResponse,
  InboxFeedTriageItem,
  SpaceId,
  WhoAmIResponse,
} from "@inkade/core";
import type { SessionBootResponse } from "@inkade/core/contracts";
import {
  ACTOR_TYPES,
  AUDIT_PRINCIPAL_KINDS,
  INBOX_FEED_KINDS,
  isInboxArchivedDocument,
  isInboxEligibleDocument,
  isInboxSnoozeActive,
  isPlainRecord,
  isSelfAuthoredInboxComment,
  isSystemInternalDocument,
  resolveInboxSpaceId,
} from "@inkade/core/pure";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { shouldAcceptMonotonicEntity } from "./replica-hydrate-freshness.ts";
import {
  hasBootstrappedReplica,
  readReplicaDocuments,
  readReplicaSpaces,
} from "./replica-readers.ts";

function extractViewerUserIdFromWhoAmI(value: WhoAmIResponse | null | undefined): string | null {
  if (!value) return null;
  if (value.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User && typeof value.userId === "string" && value.userId.length > 0) {
    return value.userId;
  }
  return null;
}

function readCachedViewerUserId(queryClient: QueryClient): string | null {
  const fromWhoAmI = extractViewerUserIdFromWhoAmI(
    queryClient.getQueryData<WhoAmIResponse>(inkadeQueryKeys.whoami()),
  );
  if (fromWhoAmI) return fromWhoAmI;
  const sessionBoot = queryClient.getQueryData<SessionBootResponse>(inkadeQueryKeys.sessionBoot());
  if (sessionBoot && sessionBoot.authenticated) {
    return extractViewerUserIdFromWhoAmI(sessionBoot.whoami);
  }
  return null;
}

async function readServerAuthFeedDocIds(
  replicaStore: LocalReplicaStore,
  docIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const auth = new Set<string>();
  const uniqueIds = [...new Set(docIds)];
  if (uniqueIds.length === 0) return auth;
  const entities = replicaStore.getEntitiesByKeys
    ? await replicaStore.getEntitiesByKeys(uniqueIds.map((id) => `document:${id}`))
    : (await Promise.all(uniqueIds.map((id) => replicaStore.getEntity("document", id)))).filter(
        (entity): entity is NonNullable<typeof entity> => entity !== null,
      );
  for (const entity of entities) {
    if (entity.syncSeq > 0) auth.add(entity.entityId);
  }
  return auth;
}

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

interface InboxFeedCountsDelta {
  total: number;
  unread: number;
  triage: number;
  agent_update: number;
  thread_waiting: number;
  comment_reply: number;
  commentUnread: number;
  actionableCount: number;
}

function createInboxFeedCountsDelta(): InboxFeedCountsDelta {
  return {
    total: 0,
    unread: 0,
    triage: 0,
    agent_update: 0,
    thread_waiting: 0,
    comment_reply: 0,
    commentUnread: 0,
    actionableCount: 0,
  };
}

function accumulateInboxFeedCountsDelta(
  target: InboxFeedCountsDelta,
  delta: InboxFeedCountsDelta,
): void {
  target.total += delta.total;
  target.unread += delta.unread;
  target.triage += delta.triage;
  target.agent_update += delta.agent_update;
  target.thread_waiting += delta.thread_waiting;
  target.comment_reply += delta.comment_reply;
  target.commentUnread += delta.commentUnread;
  target.actionableCount += delta.actionableCount;
}

function hasInboxFeedCountsDelta(delta: InboxFeedCountsDelta): boolean {
  return (
    delta.total !== 0 ||
    delta.unread !== 0 ||
    delta.triage !== 0 ||
    delta.agent_update !== 0 ||
    delta.thread_waiting !== 0 ||
    delta.comment_reply !== 0 ||
    delta.commentUnread !== 0 ||
    delta.actionableCount !== 0
  );
}

function removeInboxFeedItemFromCounts(
  delta: InboxFeedCountsDelta,
  item: InboxFeedItem,
): void {
  delta.total -= 1;
  const unread = !item.isRead;
  if (unread) {
    delta.unread -= 1;
  }
  switch (item.kind) {
    case INBOX_FEED_KINDS.byKey.CommentReply:
      delta.comment_reply -= 1;
      if (unread) delta.commentUnread -= 1;
      break;
    case INBOX_FEED_KINDS.byKey.Triage:
      delta.triage -= 1;
      if (unread) delta.actionableCount -= 1;
      break;
    case INBOX_FEED_KINDS.byKey.AgentUpdate:
      delta.agent_update -= 1;
      break;
    case INBOX_FEED_KINDS.byKey.ThreadWaiting:
      delta.thread_waiting -= 1;
      if (unread) delta.actionableCount -= 1;
      break;
  }
}

function adjustInboxFeedCountsForReadFlip(
  delta: InboxFeedCountsDelta,
  item: InboxFeedItem,
  nextIsRead: boolean,
): void {
  if (item.isRead === nextIsRead) return;
  const change = nextIsRead ? -1 : 1;
  delta.unread += change;
  if (
    item.kind === INBOX_FEED_KINDS.byKey.Triage ||
    item.kind === INBOX_FEED_KINDS.byKey.ThreadWaiting
  ) {
    delta.actionableCount += change;
  }
  if (item.kind === INBOX_FEED_KINDS.byKey.CommentReply) {
    delta.commentUnread += change;
  }
}

function applyInboxFeedCountsDelta(
  counts: InboxFeedCounts,
  delta: InboxFeedCountsDelta,
): InboxFeedCounts {
  return {
    ...counts,
    total: Math.max(0, counts.total + delta.total),
    unread: Math.max(0, counts.unread + delta.unread),
    triage: Math.max(0, counts.triage + delta.triage),
    agent_update: Math.max(0, counts.agent_update + delta.agent_update),
    thread_waiting: Math.max(0, counts.thread_waiting + delta.thread_waiting),
    comment_reply: Math.max(0, counts.comment_reply + delta.comment_reply),
    ...(counts.actionableCount !== undefined
      ? { actionableCount: Math.max(0, counts.actionableCount + delta.actionableCount) }
      : {}),
    ...(counts.commentUnread !== undefined
      ? { commentUnread: Math.max(0, counts.commentUnread + delta.commentUnread) }
      : {}),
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
  readonly pulledDocumentIds?: ReadonlySet<string> | undefined;
  readonly serverAuthoritativeIds?: ReadonlySet<string> | undefined;
  readonly hasBootstrap?: boolean | undefined;
  readonly viewerUserId?: string | null | undefined;
}): {
  readonly changed: boolean;
  readonly page: InboxFeedResponse;
  readonly countsDelta: InboxFeedCountsDelta;
} {
  const {
    page,
    docsById,
    prependItems,
    filter,
    preserveExistingOnline,
    nowMs,
    deletedDocumentIds,
    replaceDocumentIds,
    pulledDocumentIds,
    serverAuthoritativeIds,
    hasBootstrap,
    viewerUserId,
  } = params;
  let changed = prependItems.length > 0;
  const countsDelta = createInboxFeedCountsDelta();
  const nextItems: InboxFeedItem[] = prependItems.length > 0 ? [...prependItems] : [];

  for (const item of page.items) {
    if (
      item.kind === INBOX_FEED_KINDS.byKey.CommentReply &&
      viewerUserId &&
      isSelfAuthoredInboxComment(item, viewerUserId)
    ) {
      removeInboxFeedItemFromCounts(countsDelta, item);
      changed = true;
      continue;
    }
    if (item.kind !== INBOX_FEED_KINDS.byKey.Triage && item.kind !== INBOX_FEED_KINDS.byKey.AgentUpdate) {
      nextItems.push(item);
      continue;
    }
    if (deletedDocumentIds?.has(item.documentId)) {
      removeInboxFeedItemFromCounts(countsDelta, item);
      changed = true;
      continue;
    }
    const replicaDoc = docsById.get(item.documentId);
    if (!replicaDoc) {
      nextItems.push(item);
      continue;
    }
    if (
      preserveExistingOnline &&
      !shouldAcceptMonotonicEntity({
        forceReplace: replaceDocumentIds?.has(item.documentId) === true,
        isOffline: false,
        pulledNow: pulledDocumentIds?.has(item.documentId) === true,
        cachedDocument: item.document,
        replicaVersion: replicaDoc.version,
        replicaServerAuthoritative: serverAuthoritativeIds?.has(item.documentId) === true,
        replicaBootstrapped: hasBootstrap === true,
        cachedNodeCount: 0,
        replicaNodeCount: 0,
        cachedLatestNodeUpdate: item.document.updatedAt,
        replicaLatestNodeUpdate: replicaDoc.updatedAt,
      })
    ) {
      nextItems.push(item);
      continue;
    }
    if (!hasInboxSummaryChanged(item.document, replicaDoc)) {
      nextItems.push(item);
      continue;
    }

    changed = true;
    if (replicaDoc.trashedAt !== null || isSystemInternalDocument(replicaDoc)) {
      removeInboxFeedItemFromCounts(countsDelta, item);
      continue;
    }
    if (item.kind === INBOX_FEED_KINDS.byKey.Triage) {
      const archivedOrSnoozed =
        isInboxArchivedDocument(replicaDoc) || isInboxSnoozeActive(replicaDoc.triage?.snoozedUntil, nowMs);
      if (archivedOrSnoozed && filter.includeRead === false) {
        removeInboxFeedItemFromCounts(countsDelta, item);
        continue;
      }
      adjustInboxFeedCountsForReadFlip(countsDelta, item, archivedOrSnoozed);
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
      removeInboxFeedItemFromCounts(countsDelta, item);
      continue;
    }
    const nextIsRead = !replicaDoc.unreadAgentUpdate;
    adjustInboxFeedCountsForReadFlip(countsDelta, item, nextIsRead);
    nextItems.push({
      ...item,
      title: replicaDoc.title,
      spaceId: replicaDoc.spaceId,
      updatedAt: replicaDoc.updatedAt,
      isRead: nextIsRead,
      document: replicaDoc,
    });
  }

  if (hasInboxFeedCountsDelta(countsDelta)) changed = true;
  return changed
    ? { changed: true, page: { ...page, items: nextItems }, countsDelta }
    : { changed: false, page, countsDelta };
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

interface InboxViewerSyncWatcher {
  replicaStore: LocalReplicaStore;
  online: boolean;
  lastViewerUserId: string | null;
}

const inboxViewerSyncWatchers = new WeakMap<QueryClient, InboxViewerSyncWatcher>();

function isAuthViewerQueryKey(queryKey: unknown): boolean {
  if (!Array.isArray(queryKey)) return false;
  return (
    queryKey[0] === inkadeQueryKeys.all[0] &&
    (queryKey[1] === "whoami" || queryKey[1] === "session-boot")
  );
}

function triggerInboxViewerSyncIfReady(
  queryClient: QueryClient,
  watcher: InboxViewerSyncWatcher,
): void {
  const viewerUserId = readCachedViewerUserId(queryClient);
  if (!viewerUserId || viewerUserId === watcher.lastViewerUserId) return;
  watcher.lastViewerUserId = viewerUserId;
  void syncInboxFeedCachesFromReplica(queryClient, watcher.replicaStore, {
    online: watcher.online,
    viewerUserId,
  });
}

/**
 * Re-runs the Inbox feed viewer filter once whoami/sessionBoot reveal the current user ID, so a
 * cold-start sync that ran before auth arrived cannot leave self-authored comments behind.
 */
export function watchInboxFeedViewerSync(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options?: { readonly online?: boolean | undefined },
): void {
  const existing = inboxViewerSyncWatchers.get(queryClient);
  if (existing) {
    existing.replicaStore = replicaStore;
    if (options?.online !== undefined) existing.online = options.online;
    triggerInboxViewerSyncIfReady(queryClient, existing);
    return;
  }
  const watcher: InboxViewerSyncWatcher = {
    replicaStore,
    online: options?.online === true,
    lastViewerUserId: null,
  };
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" && event.type !== "added") return;
    const queryKey: unknown = event.query.queryKey;
    if (!isAuthViewerQueryKey(queryKey)) return;
    triggerInboxViewerSyncIfReady(queryClient, watcher);
  });
  inboxViewerSyncWatchers.set(queryClient, watcher);
  triggerInboxViewerSyncIfReady(queryClient, watcher);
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
    readonly pulledDocumentIds?: ReadonlySet<string> | undefined;
    readonly serverAuthoritativeIds?: ReadonlySet<string> | undefined;
    readonly hasBootstrap?: boolean | undefined;
    readonly viewerUserId?: string | null | undefined;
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
  const [allDocs, spaces, hasBootstrap] = await Promise.all([
    readReplicaDocuments(replicaStore, { includeTrashed: true }),
    readReplicaSpaces(replicaStore),
    options?.hasBootstrap !== undefined
      ? Promise.resolve(options.hasBootstrap)
      : preserveExistingOnline
        ? replicaStore.getMeta().then((meta) => hasBootstrappedReplica(meta))
        : Promise.resolve(false),
  ]);
  const docsById = new Map<string, DocumentSummary>(allDocs.map((doc) => [doc.id, doc]));
  const serverAuthoritativeIds =
    options?.serverAuthoritativeIds ??
    (preserveExistingOnline && !hasBootstrap
      ? await readServerAuthFeedDocIds(replicaStore, [...docsById.keys()])
      : undefined);
  const inboxSpaceId = resolveInboxSpaceId(spaces);
  const nowMs = Date.now();

  const resolvedViewerUserId =
    options?.viewerUserId !== undefined
      ? options.viewerUserId
      : readCachedViewerUserId(queryClient);
  const existingWatcher = inboxViewerSyncWatchers.get(queryClient);
  if (existingWatcher) {
    existingWatcher.replicaStore = replicaStore;
    if (resolvedViewerUserId !== null) existingWatcher.lastViewerUserId = resolvedViewerUserId;
  }
  if (resolvedViewerUserId === null && options?.viewerUserId === undefined) {
    watchInboxFeedViewerSync(queryClient, replicaStore, { online: options?.online });
  }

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
      const aggregatedDelta = createInboxFeedCountsDelta();
      const patchedPages = query.state.data.pages.map((page, idx) => {
        const patched = patchFeedPageFromReplica({
          page,
          docsById,
          prependItems: idx === 0 ? prependItems : [],
          filter,
          preserveExistingOnline,
          nowMs,
          deletedDocumentIds: options?.deletedDocumentIds,
          replaceDocumentIds: options?.replaceDocumentIds,
          pulledDocumentIds: options?.pulledDocumentIds,
          serverAuthoritativeIds,
          hasBootstrap,
          viewerUserId: resolvedViewerUserId,
        });
        accumulateInboxFeedCountsDelta(aggregatedDelta, patched.countsDelta);
        if (patched.changed) anyPageChanged = true;
        return patched.page;
      });
      if (anyPageChanged) {
        const nextPages = patchedPages.map((page) => ({
          ...page,
          counts: applyInboxFeedCountsDelta(page.counts, aggregatedDelta),
        }));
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
        pulledDocumentIds: options?.pulledDocumentIds,
        serverAuthoritativeIds,
        hasBootstrap,
        viewerUserId: resolvedViewerUserId,
      });
      if (patched.changed) {
        const nextPage = {
          ...patched.page,
          counts: applyInboxFeedCountsDelta(patched.page.counts, patched.countsDelta),
        };
        queryClient.setQueryData(query.queryKey, nextPage, setDataOpts);
      }
    }
  }
}
