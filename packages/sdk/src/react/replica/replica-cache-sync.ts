import type { Query, QueryClient } from "@tanstack/react-query";
import type {
  AttachmentId,
  AttachmentRecord,
  CalendarScheduledTaskItem,
  EntityAttachmentRecord,
  ObjectBlobRecord,
  OpenEntityType,
  PaginatedEntityCommentsResponse,
  PaginatedTaskListResponse,
  ProjectId,
  SpaceId,
  TaskId,
  TaskRecord,
} from "@inkade/core";
import {
  asEntityAttachmentId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  isPlainRecord,
  SYSTEM_SPACE_ID,
} from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { ListTasksParams } from "../../client.ts";
import { invalidateQueryKeyPreservingActiveFetchMore } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  readReplicaAttachments,
  readReplicaEntityComments,
  readReplicaEntityLinks,
  readReplicaEntityTags,
  readReplicaObjectBlobs,
  type ReadReplicaEntityCommentsFilter,
  type ReadReplicaEntityLinksParams,
} from "./replica-readers.ts";
import { shouldAcceptMonotonicEntity } from "./replica-hydrate-freshness.ts";
import { hasBootstrappedReplica, parseStoredEntity } from "./replica-reader-primitives.ts";
import { isInfiniteTaskData, isPaginatedTaskData } from "./task-cache-snapshot.ts";
import {
  encodeReplicaTaskCursor,
  filterTasksByScheduledState,
  readReplicaTask,
  readReplicaTaskPage,
  readReplicaTasks,
  type ReplicaTaskPage,
} from "./replica-tasks.ts";
import {
  buildProjectedCalendarTasks,
  resolveCalendarOverviewTarget,
  sortCalendarScheduledTaskItems,
} from "./calendar-projection-helpers.ts";

const DEFAULT_TASK_PAGE_SIZE = 200;
const DEFAULT_COMMENT_PAGE_SIZE = 100;

export interface CacheSyncSetOptions {
  readonly updatedAt?: number | undefined;
  /** Online background hydration must not mask HTTP errors or regress a newer task result. */
  readonly skipUnsettled?: boolean | undefined;
  /** Delta hydration restricts reads/writes strictly to queries with active observers (`type: "active"`). */
  readonly activeOnly?: boolean | undefined;
  /** Optional specific task IDs touched in this delta (bounding individual `task(id)` reads). */
  readonly targetTaskIds?: ReadonlySet<string> | undefined;
  /** Deleted task IDs whose cached `task(id)` queries should be pruned cleanly. */
  readonly deletedTaskIds?: ReadonlySet<string> | undefined;
  /** Task IDs undergoing authoritative rollback/replacement even at equal or lower version. */
  readonly replaceTaskIds?: ReadonlySet<string> | undefined;
  /** Task IDs explicitly reported as changed by the just-finished pull. */
  readonly pulledTaskIds?: ReadonlySet<string> | undefined;
  /** Task IDs whose replica row came from a server pull (`syncSeq > 0`). */
  readonly serverAuthoritativeTaskIds?: ReadonlySet<string> | undefined;
  /** Whether the local replica has completed at least one server pull. */
  readonly hasBootstrap?: boolean | undefined;
  /** When `true` (e.g., space/doc/project delete or reset), verify active `task(id)` caches exist. */
  readonly removeMissingTasks?: boolean | undefined;
}

function shouldSkipSyncTarget(
  query: { readonly state: { readonly status: string; readonly data: unknown } },
  options?: CacheSyncSetOptions,
): boolean {
  return options?.skipUnsettled === true && (query.state.status === "error" || query.state.data === undefined);
}

function toSetDataOptions(opts?: CacheSyncSetOptions): { readonly updatedAt: number } | undefined {
  return opts?.updatedAt !== undefined ? { updatedAt: opts.updatedAt } : undefined;
}

// A coalesced local delta can arrive after a newer HTTP refetch. The replica still owns
// membership and order: compare only rows present on both sides, never reinsert missing IDs.
function taskRowForHydration(
  incoming: TaskRecord,
  cached: unknown,
  options: CacheSyncSetOptions | undefined,
): TaskRecord {
  if (
    !options?.skipUnsettled ||
    options.removeMissingTasks ||
    options.deletedTaskIds?.has(incoming.id) ||
    options.replaceTaskIds?.has(incoming.id)
  ) {
    return incoming;
  }
  if (cached === undefined || cached === null) return incoming;
  const cachedTask = parseStoredEntity("task", cached);
  if (
    !cachedTask ||
    cachedTask.id !== incoming.id ||
    cachedTask.workspaceId !== incoming.workspaceId ||
    cachedTask.spaceId !== incoming.spaceId
  ) {
    return incoming;
  }
  const accept = shouldAcceptMonotonicEntity({
    isOffline: false,
    pulledNow: options.pulledTaskIds?.has(incoming.id) === true,
    cachedDocument: cachedTask,
    replicaVersion: incoming.version,
    replicaServerAuthoritative: options.serverAuthoritativeTaskIds?.has(incoming.id) === true,
    replicaBootstrapped: options.hasBootstrap === true,
    cachedNodeCount: 0,
    replicaNodeCount: 0,
    cachedLatestNodeUpdate: cachedTask.updatedAt,
    replicaLatestNodeUpdate: incoming.updatedAt,
  });
  return accept ? incoming : cachedTask;
}

function indexCachedTasks(cached: unknown, options: CacheSyncSetOptions | undefined) {
  if (!options?.skipUnsettled || options.removeMissingTasks) return null;
  const byId = new Map<TaskId, TaskRecord>();
  function collect(rows: readonly unknown[]) {
    for (const row of rows) {
      const task = parseStoredEntity("task", row);
      if (task) byId.set(task.id, task);
    }
  }
  if (Array.isArray(cached)) collect(cached);
  if (isInfiniteTaskData(cached)) {
    for (const page of cached.pages) {
      if (isPaginatedTaskData(page)) collect(page.tasks);
    }
  }
  return byId;
}

function taskListForHydration(
  incoming: readonly TaskRecord[],
  byId: ReadonlyMap<TaskId, TaskRecord> | null,
  options: CacheSyncSetOptions | undefined,
): readonly TaskRecord[] {
  if (!byId || byId.size === 0) return incoming;
  return incoming.map((row) => taskRowForHydration(row, byId.get(row.id), options));
}

async function resolveServerAuthTaskIds(
  replicaStore: LocalReplicaStore,
  taskIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const auth = new Set<string>();
  const uniqueIds = [...new Set(taskIds)];
  if (uniqueIds.length === 0) return auth;
  const entities = replicaStore.getEntitiesByKeys
    ? await replicaStore.getEntitiesByKeys(uniqueIds.map((id) => `task:${id}`))
    : (await Promise.all(uniqueIds.map((id) => replicaStore.getEntity("task", id)))).filter(
        (entity): entity is NonNullable<typeof entity> => entity !== null,
      );
  for (const entity of entities) {
    if (entity.syncSeq > 0) auth.add(entity.entityId);
  }
  return auth;
}

async function withTaskAuthOptions(
  replicaStore: LocalReplicaStore,
  tasks: readonly TaskRecord[],
  options: CacheSyncSetOptions | undefined,
): Promise<CacheSyncSetOptions | undefined> {
  if (
    !options?.skipUnsettled ||
    options.hasBootstrap ||
    options.removeMissingTasks ||
    options.serverAuthoritativeTaskIds !== undefined ||
    tasks.length === 0
  ) {
    return options;
  }
  const serverAuthoritativeTaskIds = await resolveServerAuthTaskIds(
    replicaStore,
    tasks.map((task) => task.id),
  );
  return { ...options, serverAuthoritativeTaskIds };
}

// Before bootstrap a point delta says nothing about siblings fetched over HTTP.
// Change only its named rows in this parent query, including moves out of the parent.
function subtasksForHydration(
  parentTaskId: TaskId,
  page: ReplicaTaskPage | null,
  existing: unknown,
  options: CacheSyncSetOptions | undefined,
): readonly TaskRecord[] {
  const cached = indexCachedTasks(existing, options);
  const projected = taskListForHydration(page?.tasks ?? [], cached, options);
  const changed = options?.targetTaskIds;
  if (page?.complete || !cached || !changed || options?.deletedTaskIds?.size) return projected;
  const updates = new Map(projected.filter((row) => changed.has(row.id)).map((row) => [row.id, row]));
  const result: TaskRecord[] = [];
  for (const row of cached.values()) {
    const next = changed.has(row.id) ? updates.get(row.id) : row;
    if (next?.parentTaskId === parentTaskId) result.push(next);
    updates.delete(row.id);
  }
  return result.concat([...updates.values()]);
}

function buildTaskInfinitePagesData(
  allTasks: readonly TaskRecord[],
  filter: ListTasksParams,
  existingData: unknown,
  options: CacheSyncSetOptions | undefined,
): {
  readonly pages: readonly PaginatedTaskListResponse[];
  readonly pageParams: readonly (string | null)[];
} {
  // Only reconcile materialized pages, not the entire unpaginated replica result.
  const cached = indexCachedTasks(existingData, options);
  const matched = filterTasksByScheduledState(allTasks, filter.scheduledState);
  const defaultLimit =
    typeof filter.limit === "number" && filter.limit > 0 ? filter.limit : DEFAULT_TASK_PAGE_SIZE;
  const existingPages: readonly unknown[] | null =
    isPlainRecord(existingData) && Array.isArray(existingData.pages)
      ? (existingData.pages as readonly unknown[])
      : null;

  if (!existingPages || existingPages.length <= 1) {
    const slice = taskListForHydration(matched.slice(0, defaultLimit), cached, options);
    const hasMore = slice.length < matched.length;
    const last = slice[slice.length - 1];
    return {
      pages: [
        {
          tasks: slice,
          total: matched.length,
          hasMore,
          nextCursor: hasMore && last ? encodeReplicaTaskCursor(last) : null,
        },
      ],
      pageParams: [null],
    };
  }

  const pages: PaginatedTaskListResponse[] = [];
  const pageParams: (string | null)[] = [];
  let start = 0;
  let nextPageParam: string | null = null;
  for (let i = 0; i < existingPages.length; i += 1) {
    const rawPage = existingPages[i];
    const rawTasks: unknown = isPlainRecord(rawPage) ? rawPage.tasks : null;
    const pageLen =
      Array.isArray(rawTasks) && rawTasks.length > 0 ? rawTasks.length : defaultLimit;
    const slice = taskListForHydration(matched.slice(start, start + pageLen), cached, options);
    start += slice.length;
    const hasMore = start < matched.length;
    const last = slice[slice.length - 1];
    const nextCursor = hasMore && last ? encodeReplicaTaskCursor(last) : null;
    pages.push({
      tasks: slice,
      total: matched.length,
      hasMore,
      nextCursor,
    });
    pageParams.push(nextPageParam);
    nextPageParam = nextCursor;
    if (!hasMore || !nextPageParam) break;
  }

  return { pages, pageParams };
}

async function syncCalendarEventCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  readUnpaginated: (filter: ListTasksParams) => Promise<TaskRecord[] | null>,
  queries: readonly Query[],
  isCurrent: (query: Query) => boolean,
  setOpts: { readonly updatedAt: number } | undefined,
): Promise<void> {
  if (queries.length === 0) return;

  const meta = await replicaStore.getMeta();
  const bootstrapped = hasBootstrappedReplica(meta);
  const knownTaskIds = bootstrapped
    ? null
    : new Set((await replicaStore.listEntities("task")).map((entity) => entity.entityId));

  for (const q of queries) {
    if (!isCurrent(q)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || (!isPlainRecord(key[2]) && key[2] !== undefined)) continue;
    if (Array.isArray(q.state.data)) continue;

    const overview = resolveCalendarOverviewTarget(q.state.data);
    if (!overview) {
      invalidateQueryKeyPreservingActiveFetchMore(queryClient, key);
      continue;
    }

    const filter = (key[2] ?? {}) as {
      readonly start?: unknown;
      readonly end?: unknown;
      readonly spaceId?: unknown;
      readonly projectId?: unknown;
      readonly includeCompleted?: unknown;
    };
    const replicaTasks = await readUnpaginated({
      ...(typeof filter.spaceId === "string" ? { spaceId: filter.spaceId as SpaceId } : {}),
      ...(typeof filter.projectId === "string" ? { projectId: filter.projectId as ProjectId } : {}),
      includeCompleted: filter.includeCompleted !== false,
    });
    if (!isCurrent(q)) continue;
    if (replicaTasks === null) {
      invalidateQueryKeyPreservingActiveFetchMore(queryClient, key);
      continue;
    }

    const projected = buildProjectedCalendarTasks(replicaTasks, filter);
    let nextTasks: CalendarScheduledTaskItem[];
    if (bootstrapped || !knownTaskIds) {
      nextTasks = projected;
    } else {
      const projectedById = new Map(projected.map((item) => [item.taskId, item] as const));
      const merged: CalendarScheduledTaskItem[] = [];
      for (const existingItem of overview.tasks) {
        if (!knownTaskIds.has(existingItem.taskId)) {
          merged.push(existingItem);
          continue;
        }
        const replacement = projectedById.get(existingItem.taskId);
        if (replacement) {
          merged.push(replacement);
          projectedById.delete(existingItem.taskId);
        }
      }
      for (const remaining of projectedById.values()) {
        merged.push(remaining);
      }
      nextTasks = sortCalendarScheduledTaskItems(merged);
    }
    queryClient.setQueryData(key, { ...overview, tasks: nextTasks }, setOpts);
  }
}

function resolveInfiniteTaskListPageSize(key: readonly unknown[]): { readonly matched: boolean; readonly pageSize: number | undefined } {
  if (key[3] !== "infinite") return { matched: false, pageSize: undefined };
  if (key.length === 4) return { matched: true, pageSize: undefined };
  const candidate = key[4];
  if (key.length === 5 && typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
    return { matched: true, pageSize: Math.max(1, Math.floor(candidate)) };
  }
  return { matched: false, pageSize: undefined };
}

async function syncTaskListQueriesFromReplica(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly lists: readonly Query[];
  readonly isCurrent: (q: Query) => boolean;
  readonly readUnpaginated: (filter: ListTasksParams) => Promise<TaskRecord[] | null>;
  readonly resolvedOptions: CacheSyncSetOptions | undefined;
  readonly setOpts: { readonly updatedAt: number } | undefined;
}): Promise<void> {
  const { queryClient, replicaStore, lists, isCurrent, readUnpaginated, resolvedOptions, setOpts } = params;
  for (const q of lists) {
    if (!isCurrent(q)) continue;
    const key = q.queryKey;
    // Both task key factories always supply an object, including the unfiltered list.
    if (!isPlainRecord(key[2])) continue;
    const filter: ListTasksParams = key[2];
    if (key.length === 3) {
      const tasks = await readReplicaTasks(replicaStore, filter);
      if (tasks !== null && isCurrent(q)) {
        const cached = indexCachedTasks(q.state.data, resolvedOptions);
        const taskOpts = cached ? await withTaskAuthOptions(replicaStore, tasks, resolvedOptions) : resolvedOptions;
        if (isCurrent(q)) {
          queryClient.setQueryData(key, taskListForHydration(tasks, cached, taskOpts), setOpts);
        }
      }
      continue;
    }
    const infMatch = resolveInfiniteTaskListPageSize(key);
    if (!infMatch.matched) continue;
    const effectiveFilter = infMatch.pageSize !== undefined ? { ...filter, limit: infMatch.pageSize } : filter;
    const allTasks = await readUnpaginated(filter);
    if (allTasks !== null && isCurrent(q)) {
      const cached = indexCachedTasks(q.state.data, resolvedOptions);
      const taskOpts = cached ? await withTaskAuthOptions(replicaStore, allTasks, resolvedOptions) : resolvedOptions;
      if (isCurrent(q)) {
        const nextPages = buildTaskInfinitePagesData(allTasks, effectiveFilter, q.state.data, taskOpts);
        queryClient.setQueryData(key, nextPages, setOpts);
      }
    }
  }
}

/** Projects mounted task lists, infinite task pages, task subtasks, and calendar overview caches from `replicaStore`. */
export async function syncTaskCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
  options?: CacheSyncSetOptions,
): Promise<void> {
  if (!replicaStore) return;
  const resolvedOptions: CacheSyncSetOptions | undefined =
    options?.skipUnsettled && options.hasBootstrap === undefined && !options.removeMissingTasks
      ? { ...options, hasBootstrap: hasBootstrappedReplica(await replicaStore.getMeta()) }
      : options;
  const setOpts = toSetDataOptions(resolvedOptions);
  const unpaginatedMemo = new Map<string, Promise<TaskRecord[] | null>>();
  const readUnpaginated = (filter: ListTasksParams): Promise<TaskRecord[] | null> => {
    const normalized: ListTasksParams = { ...filter };
    delete (normalized as Record<string, unknown>).cursor;
    delete (normalized as Record<string, unknown>).limit;
    const memoKey = JSON.stringify(normalized);
    let pending = unpaginatedMemo.get(memoKey);
    if (!pending) {
      pending = readReplicaTasks(replicaStore, normalized);
      unpaginatedMemo.set(memoKey, pending);
    }
    return pending;
  };

  // Capture every target before the first store read. A cleared session can reuse a key
  // but not the Query instance; never publish the old replica into a replacement.
  const cache = queryClient.getQueryCache();
  const targets = (queryKey: readonly unknown[]) =>
    cache.findAll({ queryKey, type: options?.activeOnly ? "active" : "all" });
  const isCurrent = (q: Query) => cache.get(q.queryHash) === q &&
    (!options?.activeOnly || q.isActive()) && !shouldSkipSyncTarget(q, options);
  const lists = targets(inkadeQueryKeys.tasksPrefix());
  const children = targets(inkadeQueryKeys.taskSubtasksPrefix());
  const details = targets(inkadeQueryKeys.taskPrefix());
  const calendars = targets(inkadeQueryKeys.calendarEventsPrefix());
  await syncTaskListQueriesFromReplica({
    queryClient,
    replicaStore,
    lists,
    isCurrent,
    readUnpaginated,
    resolvedOptions,
    setOpts,
  });

  for (const q of children) {
    if (!isCurrent(q)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || typeof key[2] !== "string" || !key[2] || key[2].startsWith("__")) {
      continue;
    }
    const parentTaskId = key[2] as TaskId;
    const page = await readReplicaTaskPage(replicaStore, { parentTaskId, includeCompleted: true });
    if (!isCurrent(q)) continue;
    const pageTasks = page ? page.tasks : [];
    const taskOpts = await withTaskAuthOptions(replicaStore, pageTasks, resolvedOptions);
    if (!isCurrent(q)) continue;
    queryClient.setQueryData(key, subtasksForHydration(parentTaskId, page, q.state.data, taskOpts), setOpts);
  }

  for (const q of details) {
    if (!isCurrent(q)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || typeof key[2] !== "string" || !key[2]) continue;
    const taskId = key[2] as TaskId;
    if (
      resolvedOptions?.targetTaskIds &&
      !resolvedOptions.targetTaskIds.has(taskId) &&
      !resolvedOptions.deletedTaskIds?.has(taskId) &&
      !resolvedOptions.removeMissingTasks
    ) {
      continue;
    }
    const task = await readReplicaTask(replicaStore, taskId);
    if (!isCurrent(q)) continue;
    if (task !== null) {
      const taskOpts = await withTaskAuthOptions(replicaStore, [task], resolvedOptions);
      if (!isCurrent(q)) continue;
      queryClient.setQueryData(key, taskRowForHydration(task, q.state.data, taskOpts), setOpts);
    } else if (resolvedOptions?.removeMissingTasks || resolvedOptions?.deletedTaskIds?.has(taskId)) {
      queryClient.removeQueries({ queryKey: key, exact: true });
    }
  }

  await syncCalendarEventCachesFromReplica(
    queryClient,
    replicaStore,
    readUnpaginated,
    calendars,
    isCurrent,
    setOpts,
  );
}

function collectCachedCommentTargetTitles(existingData: unknown): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  const rows: readonly unknown[] | null = Array.isArray(existingData)
    ? existingData
    : isPlainRecord(existingData) && Array.isArray(existingData.comments)
      ? (existingData.comments as readonly unknown[])
      : null;
  if (!rows) return titles;
  for (const item of rows) {
    if (
      isPlainRecord(item) &&
      typeof item.id === "string" &&
      typeof item.targetTitle === "string" &&
      item.targetTitle.trim().length > 0
    ) {
      titles.set(item.id, item.targetTitle.trim());
    }
  }
  return titles;
}

/** Projects mounted entity-comment queries (both array lists and paginated feeds) from `replicaStore`. */
export async function syncCommentCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
  target?: { readonly targetType: OpenEntityType; readonly targetId: string },
  options?: CacheSyncSetOptions,
): Promise<void> {
  if (!replicaStore) return;
  const resolvedOptions: CacheSyncSetOptions | undefined =
    options?.skipUnsettled && options.hasBootstrap === undefined && !options.removeMissingTasks
      ? { ...options, hasBootstrap: hasBootstrappedReplica(await replicaStore.getMeta()) }
      : options;
  const setOpts = toSetDataOptions(resolvedOptions);

  for (const q of queryClient
    .getQueryCache()
    .findAll({
      queryKey: inkadeQueryKeys.entityCommentsPrefix(),
      type: options?.activeOnly ? "active" : "all",
    })) {
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    const isListKey = key.length === 3 && (isPlainRecord(key[2]) || key[2] === undefined);
    const isPageKey =
      key.length === 4 &&
      key[3] === "page" &&
      (isPlainRecord(key[2]) || key[2] === undefined);
    if (!isListKey && !isPageKey) continue;

    const filter = (key[2] ?? {}) as ReadReplicaEntityCommentsFilter;
    if (target) {
      if (filter.targetType !== undefined && filter.targetType !== target.targetType) continue;
      if (filter.targetId !== undefined && filter.targetId !== target.targetId) continue;
    }

    const existingTitles = collectCachedCommentTargetTitles(q.state.data);
    const mergeExistingTitle = <T extends { readonly id: string; readonly targetTitle?: string | undefined }>(
      item: T,
    ): T => {
      if (item.targetTitle?.trim()) return item;
      const preserved = existingTitles.get(item.id);
      return preserved ? { ...item, targetTitle: preserved } : item;
    };

    if (isListKey) {
      const items = (await readReplicaEntityComments(replicaStore, filter)).map(mergeExistingTitle);
      queryClient.setQueryData(key, items, setOpts);
      continue;
    }

    const offset = filter.offset !== undefined && filter.offset > 0 ? filter.offset : 0;
    const limit =
      filter.limit !== undefined && filter.limit > 0 ? filter.limit : DEFAULT_COMMENT_PAGE_SIZE;
    const allComments = await readReplicaEntityComments(replicaStore, {
      ...filter,
      offset: undefined,
      limit: undefined,
    });
    const slice = allComments.slice(offset, offset + limit).map(mergeExistingTitle);
    const page: PaginatedEntityCommentsResponse = {
      comments: slice,
      total: allComments.length,
      hasMore: offset + slice.length < allComments.length,
    };
    queryClient.setQueryData(key, page, setOpts);
  }
}

/** Projects all mounted entity-link list queries from `replicaStore`. */
export async function syncEntityLinkCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
  options?: CacheSyncSetOptions,
): Promise<void> {
  if (!replicaStore) return;
  const resolvedOptions: CacheSyncSetOptions | undefined =
    options?.skipUnsettled && options.hasBootstrap === undefined && !options.removeMissingTasks
      ? { ...options, hasBootstrap: hasBootstrappedReplica(await replicaStore.getMeta()) }
      : options;
  const setOpts = toSetDataOptions(resolvedOptions);
  for (const q of queryClient
    .getQueryCache()
    .findAll({
      queryKey: inkadeQueryKeys.entityLinksPrefix(),
      type: options?.activeOnly ? "active" : "all",
    })) {
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || (!isPlainRecord(key[2]) && key[2] !== undefined)) continue;
    const filter = (key[2] ?? {}) as ReadReplicaEntityLinksParams;
    const links = await readReplicaEntityLinks(replicaStore, filter);
    queryClient.setQueryData(key, links, setOpts);
  }
}

function collectCachedAttachmentsById(
  queryClient: QueryClient,
  extraAttachments?: readonly AttachmentRecord[],
): Map<AttachmentId, AttachmentRecord> {
  const byId = new Map<AttachmentId, AttachmentRecord>();
  for (const q of queryClient
    .getQueryCache()
    .findAll({
      queryKey: inkadeQueryKeys.attachmentsPrefix(),
    })) {
    const data = q.state.data;
    if (!Array.isArray(data)) continue;
    for (const item of data) {
      if (isPlainRecord(item) && typeof item.id === "string" && typeof item.filename === "string") {
        byId.set(item.id as AttachmentId, item as unknown as AttachmentRecord);
      }
    }
  }
  for (const att of extraAttachments ?? []) {
    byId.set(att.id, att);
  }
  return byId;
}

function toEntityAttachmentProjection(blob: ObjectBlobRecord): EntityAttachmentRecord {
  return {
    id: asEntityAttachmentId(blob.id),
    workspaceId: blob.workspaceId,
    entityType: blob.objectType,
    entityId: blob.objectId,
    attachmentId: blob.blobId,
    spaceId: blob.spaceId ?? asSpaceId(SYSTEM_SPACE_ID),
    role: blob.role,
    createdAt: blob.createdAt,
    deletedAt: blob.deletedAt,
  };
}

/** Projects mounted `entity-attachments` and `attachments` list queries from `replicaStore`. */
async function syncAttachmentCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
  extraAttachments?: readonly AttachmentRecord[],
  options?: CacheSyncSetOptions,
): Promise<void> {
  if (!replicaStore) return;
  const resolvedOptions: CacheSyncSetOptions | undefined =
    options?.skipUnsettled && options.hasBootstrap === undefined && !options.removeMissingTasks
      ? { ...options, hasBootstrap: hasBootstrappedReplica(await replicaStore.getMeta()) }
      : options;
  const setOpts = toSetDataOptions(resolvedOptions);
  const fallbackById = collectCachedAttachmentsById(queryClient, extraAttachments);

  for (const q of queryClient
    .getQueryCache()
    .findAll({
      queryKey: inkadeQueryKeys.entityAttachmentsPrefix(),
      type: options?.activeOnly ? "active" : "all",
    })) {
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || (!isPlainRecord(key[2]) && key[2] !== undefined)) continue;
    const filter = (key[2] ?? {}) as Partial<
      Pick<EntityAttachmentRecord, "entityType" | "entityId" | "attachmentId">
    >;
    const blobs = await readReplicaObjectBlobs(replicaStore, {
      objectType: filter.entityType,
      objectId: filter.entityId,
      blobId: filter.attachmentId,
    });
    queryClient.setQueryData(key, blobs.map(toEntityAttachmentProjection), setOpts);
  }

  for (const q of queryClient
    .getQueryCache()
    .findAll({
      queryKey: inkadeQueryKeys.attachmentsPrefix(),
      type: options?.activeOnly ? "active" : "all",
    })) {
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || (!isPlainRecord(key[2]) && key[2] !== undefined)) continue;
    const filter = (key[2] ?? {}) as {
      readonly entityType?: OpenEntityType | undefined;
      readonly entityId?: string | undefined;
      readonly orphanOnly?: boolean | undefined;
    };
    const items = await readReplicaAttachments(replicaStore, filter, fallbackById);
    queryClient.setQueryData(key, items, setOpts);
  }
}

/** Projects mounted `entity-tags` queries from `replicaStore`. */
export async function syncEntityTagQueriesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
  options?: CacheSyncSetOptions,
): Promise<void> {
  if (!replicaStore) return;
  const setOpts = toSetDataOptions(options);
  const cache = queryClient.getQueryCache();
  const targets = cache.findAll({
    queryKey: inkadeQueryKeys.entityTagsPrefix(),
    type: options?.activeOnly ? "active" : "all",
  });
  for (const q of targets) {
    if (cache.get(q.queryHash) !== q) continue;
    if (options?.activeOnly && !q.isActive()) continue;
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    if (key.length !== 4 || typeof key[2] !== "string" || typeof key[3] !== "string") continue;
    const tags = await readReplicaEntityTags(replicaStore, {
      entityType: key[2] as OpenEntityType,
      entityId: key[3],
    });
    if (cache.get(q.queryHash) !== q) continue;
    if (options?.activeOnly && !q.isActive()) continue;
    if (shouldSkipSyncTarget(q, options)) continue;
    queryClient.setQueryData(key, tags, setOpts);
  }
}

/** Syncs all replica-projected non-document caches needed during offline hydration or online deltas. */
export async function syncNonDocCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  entityTypes?: ReadonlySet<OpenEntityType>,
  options?: CacheSyncSetOptions,
): Promise<void> {
  if (!entityTypes || entityTypes.has(CORE_ENTITY_TYPES.byKey.Task)) {
    await syncTaskCachesFromReplica(queryClient, replicaStore, options);
  }
  if (!entityTypes || entityTypes.has(CORE_ENTITY_TYPES.byKey.EntityComment)) {
    await syncCommentCachesFromReplica(queryClient, replicaStore, undefined, options);
  }
  if (!entityTypes || entityTypes.has(CORE_ENTITY_TYPES.byKey.EntityLink)) {
    await syncEntityLinkCachesFromReplica(queryClient, replicaStore, options);
  }
  if (!entityTypes || entityTypes.has(CORE_ENTITY_TYPES.byKey.EntityTag)) {
    await syncEntityTagQueriesFromReplica(queryClient, replicaStore, options);
  }
  if (!entityTypes || entityTypes.has(CORE_ENTITY_TYPES.byKey.ObjectBlob) || entityTypes.has(CORE_ENTITY_TYPES.byKey.AttachmentMeta)) {
    await syncAttachmentCachesFromReplica(queryClient, replicaStore, undefined, options);
  }
}
