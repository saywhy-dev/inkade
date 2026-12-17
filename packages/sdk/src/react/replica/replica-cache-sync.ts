import type { QueryClient } from "@tanstack/react-query";
import {
  asEntityAttachmentId,
  asSpaceId,
  isCustomEntityType,
  isPlainRecord,
  SYSTEM_SPACE_ID,
  type AttachmentId,
  type AttachmentRecord,
  type CalendarScheduledTaskItem,
  type EntityAttachmentRecord,
  type ObjectBlobRecord,
  type OpenEntityType,
  type PaginatedEntityCommentsResponse,
  type PaginatedTaskListResponse,
  type ProjectId,
  type SpaceId,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { ListTasksParams } from "../../client.ts";
import { invalidateQueryKeyPreservingActiveFetchMore } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  buildReplicaEntityRecord,
  readReplicaAttachments,
  readReplicaEntityComments,
  readReplicaEntityLinks,
  readReplicaObjectBlobs,
  toReplicaSyncEntityType,
  type ReadReplicaEntityCommentsFilter,
  type ReadReplicaEntityLinksParams,
} from "./replica-readers.ts";
import { hasBootstrappedReplica } from "./replica-reader-primitives.ts";
import { readReplicaTask, readReplicaTasks, readReplicaTaskSubtasks } from "./replica-tasks.ts";
import {
  buildProjectedCalendarTasks,
  resolveCalendarOverviewTarget,
  sortCalendarScheduledTaskItems,
} from "./calendar-projection-helpers.ts";

const DEFAULT_TASK_PAGE_SIZE = 200;
const DEFAULT_COMMENT_PAGE_SIZE = 100;

export interface CacheSyncSetOptions {
  readonly updatedAt?: number | undefined;
  /** Online background hydration skips error/unsettled queries so authoritative HTTP errors are never masked. */
  readonly skipUnsettled?: boolean | undefined;
  /** Delta hydration restricts reads/writes strictly to queries with active observers (`type: "active"`). */
  readonly activeOnly?: boolean | undefined;
  /** Optional specific task IDs touched in this delta (bounding individual `task(id)` reads). */
  readonly targetTaskIds?: ReadonlySet<string> | undefined;
  /** Deleted task IDs whose cached `task(id)` queries should be pruned cleanly. */
  readonly deletedTaskIds?: ReadonlySet<string> | undefined;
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

function buildTaskInfinitePagesData(
  allTasks: readonly TaskRecord[],
  filter: ListTasksParams,
  existingData: unknown,
): { readonly pages: readonly PaginatedTaskListResponse[]; readonly pageParams: readonly number[] } {
  const defaultLimit =
    typeof filter.limit === "number" && filter.limit > 0 ? filter.limit : DEFAULT_TASK_PAGE_SIZE;
  const existingPages: readonly unknown[] | null =
    isPlainRecord(existingData) && Array.isArray(existingData.pages)
      ? (existingData.pages as readonly unknown[])
      : null;
  const existingParams: readonly unknown[] | null =
    isPlainRecord(existingData) && Array.isArray(existingData.pageParams)
      ? (existingData.pageParams as readonly unknown[])
      : null;

  if (!existingPages || existingPages.length <= 1) {
    const slice = allTasks.slice(0, defaultLimit);
    return {
      pages: [{ tasks: slice, total: allTasks.length, hasMore: slice.length < allTasks.length }],
      pageParams: [0],
    };
  }

  const pages: PaginatedTaskListResponse[] = [];
  const pageParams: number[] = [];
  let cursor = 0;
  for (let i = 0; i < existingPages.length; i += 1) {
    const rawPage = existingPages[i];
    const rawTasks: unknown = isPlainRecord(rawPage) ? rawPage.tasks : null;
    const pageLen =
      Array.isArray(rawTasks) && rawTasks.length > 0 ? rawTasks.length : defaultLimit;
    const rawParam = existingParams?.[i];
    const offset = typeof rawParam === "number" && rawParam >= 0 ? rawParam : cursor;
    const slice = allTasks.slice(offset, offset + pageLen);
    cursor = offset + slice.length;
    pages.push({
      tasks: slice,
      total: allTasks.length,
      hasMore: cursor < allTasks.length,
    });
    pageParams.push(offset);
    if (cursor >= allTasks.length && i > 0) break;
  }

  return { pages, pageParams };
}

async function syncCalendarEventCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  readUnpaginated: (filter: ListTasksParams) => Promise<TaskRecord[] | null>,
  options: CacheSyncSetOptions | undefined,
  setOpts: { readonly updatedAt: number } | undefined,
): Promise<void> {
  const queryType = options?.activeOnly ? "active" : "all";
  const queries = queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.calendarEventsPrefix(), type: queryType });
  if (queries.length === 0) return;

  const meta = await replicaStore.getMeta();
  const bootstrapped = hasBootstrappedReplica(meta);
  const knownTaskIds = bootstrapped
    ? null
    : new Set((await replicaStore.listEntities("task")).map((entity) => entity.entityId));

  for (const q of queries) {
    if (shouldSkipSyncTarget(q, options)) continue;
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

/** Projects mounted task lists, infinite task pages, task subtasks, and calendar overview caches from `replicaStore`. */
export async function syncTaskCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
  options?: CacheSyncSetOptions,
): Promise<void> {
  if (!replicaStore) return;
  const setOpts = toSetDataOptions(options);
  const unpaginatedMemo = new Map<string, Promise<TaskRecord[] | null>>();
  const readUnpaginated = (filter: ListTasksParams): Promise<TaskRecord[] | null> => {
    const normalized: ListTasksParams = { ...filter };
    delete (normalized as Record<string, unknown>).offset;
    delete (normalized as Record<string, unknown>).limit;
    const memoKey = JSON.stringify(normalized);
    let pending = unpaginatedMemo.get(memoKey);
    if (!pending) {
      pending = readReplicaTasks(replicaStore, normalized);
      unpaginatedMemo.set(memoKey, pending);
    }
    return pending;
  };

  const queryType = options?.activeOnly ? "active" : "all";
  const taskListQueries = queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.tasksPrefix(), type: queryType });
  for (const q of taskListQueries) {
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    if (key.length === 3 && (isPlainRecord(key[2]) || key[2] === undefined)) {
      const filter = (key[2] ?? {}) as ListTasksParams;
      const tasks = await readReplicaTasks(replicaStore, filter);
      if (tasks !== null) {
        queryClient.setQueryData(key, tasks, setOpts);
      }
      continue;
    }
    if (
      key.length === 4 &&
      key[3] === "infinite" &&
      (isPlainRecord(key[2]) || key[2] === undefined)
    ) {
      const filter = (key[2] ?? {}) as ListTasksParams;
      const allTasks = await readUnpaginated(filter);
      if (allTasks !== null) {
        const nextPages = buildTaskInfinitePagesData(allTasks, filter, q.state.data);
        queryClient.setQueryData(key, nextPages, setOpts);
      }
    }
  }

  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.taskSubtasksPrefix(), type: queryType })) {
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || typeof key[2] !== "string" || !key[2] || key[2].startsWith("__")) {
      continue;
    }
    const subtasks = await readReplicaTaskSubtasks(replicaStore, key[2] as TaskId);
    queryClient.setQueryData(key, subtasks, setOpts);
  }

  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.taskPrefix(), type: queryType })) {
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || typeof key[2] !== "string" || !key[2]) continue;
    const taskId = key[2] as TaskId;
    if (
      options?.targetTaskIds &&
      !options.targetTaskIds.has(taskId) &&
      !options.deletedTaskIds?.has(taskId) &&
      !options.removeMissingTasks
    ) {
      continue;
    }
    const task = await readReplicaTask(replicaStore, taskId);
    if (task !== null) {
      queryClient.setQueryData(key, task, setOpts);
    } else if (options?.removeMissingTasks || options?.deletedTaskIds?.has(taskId)) {
      queryClient.removeQueries({ queryKey: key, exact: true });
    }
  }

  await syncCalendarEventCachesFromReplica(
    queryClient,
    replicaStore,
    readUnpaginated,
    options,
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
  const setOpts = toSetDataOptions(options);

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
  const setOpts = toSetDataOptions(options);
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
  const setOpts = toSetDataOptions(options);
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

/** Writes an optimistic `object_blob` (and optional `attachment_meta`) and syncs caches. */
export async function applyOptimisticAttachmentBindToReplicaAndCaches(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly binding: ObjectBlobRecord;
  readonly spaceId: SpaceId;
  readonly nowIso: string;
  readonly attachment?: AttachmentRecord | undefined;
}): Promise<void> {
  const { queryClient, replicaStore, binding, spaceId, nowIso, attachment } = params;
  const syncRootType = toReplicaSyncEntityType(binding.objectType);
  const scopeRootType =
    syncRootType === "document" ||
    syncRootType === "task" ||
    syncRootType === "project" ||
    (syncRootType !== null && isCustomEntityType(syncRootType))
      ? syncRootType
      : null;
  const hasMeta = attachment ? Boolean(await replicaStore.getEntity("attachment_meta", attachment.id)) : true;
  await replicaStore.applyEntriesMonotonic([
    buildReplicaEntityRecord("object_blob", binding.id, binding, {
      spaceId,
      scopeRootType,
      scopeRootId: scopeRootType ? binding.objectId : null,
      version: null,
      updatedAt: nowIso,
    }),
    ...(!hasMeta && attachment
      ? [
          buildReplicaEntityRecord("attachment_meta", attachment.id, attachment, {
            spaceId,
            scopeRootType: null,
            scopeRootId: null,
            version: 1,
            updatedAt: nowIso,
          }),
        ]
      : []),
  ]);
  await syncAttachmentCachesFromReplica(
    queryClient,
    replicaStore,
    attachment ? [attachment] : undefined,
  );
}

/** Removes matching `object_blob` from `replicaStore` and refreshes attachment caches. */
export async function removeOptimisticAttachmentBindFromReplicaAndCaches(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly blobId: AttachmentId;
  readonly objectType: OpenEntityType;
  readonly objectId: string;
  readonly explicitId?: ObjectBlobRecord["id"] | undefined;
}): Promise<ObjectBlobRecord["id"] | undefined> {
  const { queryClient, replicaStore, blobId, objectType, objectId, explicitId } = params;
  let bindingId = explicitId;
  if (!bindingId) {
    const existing = await readReplicaObjectBlobs(replicaStore, {
      blobId,
      objectType,
      objectId,
    });
    bindingId = existing[0]?.id;
  }
  if (bindingId) {
    await replicaStore.deleteEntity("object_blob", bindingId);
  }
  await syncAttachmentCachesFromReplica(queryClient, replicaStore);
  return bindingId;
}

/** Syncs all replica-projected non-document caches needed during offline hydration or online deltas. */
export async function syncNonDocCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  entityTypes?: ReadonlySet<OpenEntityType>,
  options?: CacheSyncSetOptions,
): Promise<void> {
  if (!entityTypes || entityTypes.has("task")) {
    await syncTaskCachesFromReplica(queryClient, replicaStore, options);
  }
  if (!entityTypes || entityTypes.has("entity_comment")) {
    await syncCommentCachesFromReplica(queryClient, replicaStore, undefined, options);
  }
  if (!entityTypes || entityTypes.has("entity_link")) {
    await syncEntityLinkCachesFromReplica(queryClient, replicaStore, options);
  }
  if (!entityTypes || entityTypes.has("object_blob") || entityTypes.has("attachment_meta")) {
    await syncAttachmentCachesFromReplica(queryClient, replicaStore, undefined, options);
  }
}
