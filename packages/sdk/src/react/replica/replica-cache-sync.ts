import type { QueryClient } from "@tanstack/react-query";
import {
  isPlainRecord,
  type AttachmentId,
  type AttachmentRecord,
  type EntityAttachmentRecord,
  type EntityType,
  type PaginatedEntityCommentsResponse,
  type PaginatedTaskListResponse,
  type SpaceId,
  type SyncEntityType,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { ListTasksParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  buildReplicaEntityRecord,
  readReplicaAttachments,
  readReplicaEntityAttachments,
  readReplicaEntityComments,
  readReplicaEntityLinks,
  toReplicaSyncEntityType,
  type ReadReplicaEntityCommentsFilter,
  type ReadReplicaEntityLinksParams,
} from "./replica-readers.ts";
import { readReplicaTasks, readReplicaTaskSubtasks } from "./replica-tasks.ts";

const DEFAULT_TASK_PAGE_SIZE = 200;
const DEFAULT_COMMENT_PAGE_SIZE = 100;

export interface CacheSyncSetOptions {
  readonly updatedAt?: number | undefined;
  /** Online background hydration skips error/unsettled queries so authoritative HTTP errors are never masked. */
  readonly skipUnsettled?: boolean | undefined;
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

/** Projects mounted task lists, infinite task pages, and task subtask caches from `replicaStore`. */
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

  for (const q of queryClient.getQueryCache().findAll({ queryKey: inkadeQueryKeys.tasksPrefix() })) {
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
    .findAll({ queryKey: inkadeQueryKeys.taskSubtasksPrefix() })) {
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || typeof key[2] !== "string" || !key[2] || key[2].startsWith("__")) {
      continue;
    }
    const subtasks = await readReplicaTaskSubtasks(replicaStore, key[2] as TaskId);
    queryClient.setQueryData(key, subtasks, setOpts);
  }
}

/** Projects mounted entity-comment queries (both array lists and paginated feeds) from `replicaStore`. */
export async function syncCommentCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
  target?: { readonly targetType: EntityType; readonly targetId: string },
  options?: CacheSyncSetOptions,
): Promise<void> {
  if (!replicaStore) return;
  const setOpts = toSetDataOptions(options);

  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.entityCommentsPrefix() })) {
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

    if (isListKey) {
      const items = await readReplicaEntityComments(replicaStore, filter);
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
    const slice = allComments.slice(offset, offset + limit);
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
    .findAll({ queryKey: inkadeQueryKeys.entityLinksPrefix() })) {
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
    .findAll({ queryKey: inkadeQueryKeys.attachmentsPrefix() })) {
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

/** Projects mounted `entity-attachments` and `attachments` list queries from `replicaStore`. */
export async function syncAttachmentCachesFromReplica(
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
    .findAll({ queryKey: inkadeQueryKeys.entityAttachmentsPrefix() })) {
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || (!isPlainRecord(key[2]) && key[2] !== undefined)) continue;
    const filter = (key[2] ?? {}) as Partial<
      Pick<EntityAttachmentRecord, "entityType" | "entityId" | "attachmentId">
    >;
    const bindings = await readReplicaEntityAttachments(replicaStore, filter);
    queryClient.setQueryData(key, bindings, setOpts);
  }

  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.attachmentsPrefix() })) {
    if (shouldSkipSyncTarget(q, options)) continue;
    const key = q.queryKey;
    if (key.length !== 3 || (!isPlainRecord(key[2]) && key[2] !== undefined)) continue;
    const filter = (key[2] ?? {}) as {
      readonly entityType?: EntityType | undefined;
      readonly entityId?: string | undefined;
      readonly orphanOnly?: boolean | undefined;
    };
    const items = await readReplicaAttachments(replicaStore, filter, fallbackById);
    queryClient.setQueryData(key, items, setOpts);
  }
}

/** Writes an optimistic `entity_attachment` (and optional `attachment_meta`) and syncs caches. */
export async function applyOptimisticAttachmentBindToReplicaAndCaches(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly binding: EntityAttachmentRecord;
  readonly spaceId: SpaceId;
  readonly nowIso: string;
  readonly attachment?: AttachmentRecord | undefined;
}): Promise<void> {
  const { queryClient, replicaStore, binding, spaceId, nowIso, attachment } = params;
  const syncRootType = toReplicaSyncEntityType(binding.entityType);
  const scopeRootType =
    syncRootType === "document" || syncRootType === "task" || syncRootType === "project"
      ? syncRootType
      : null;
  const hasMeta = attachment ? Boolean(await replicaStore.getEntity("attachment_meta", attachment.id)) : true;
  await replicaStore.applyEntriesMonotonic([
    buildReplicaEntityRecord("entity_attachment", binding.id, binding, {
      spaceId,
      scopeRootType,
      scopeRootId: scopeRootType ? binding.entityId : null,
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

/** Removes matching `entity_attachment` from `replicaStore` and refreshes attachment caches. */
export async function removeOptimisticAttachmentBindFromReplicaAndCaches(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly attachmentId: AttachmentId;
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly explicitId?: EntityAttachmentRecord["id"] | undefined;
}): Promise<EntityAttachmentRecord["id"] | undefined> {
  const { queryClient, replicaStore, attachmentId, entityType, entityId, explicitId } = params;
  let bindingId = explicitId;
  if (!bindingId) {
    const existing = await readReplicaEntityAttachments(replicaStore, {
      attachmentId,
      entityType,
      entityId,
    });
    bindingId = existing[0]?.id;
  }
  if (bindingId) {
    await replicaStore.deleteEntity("entity_attachment", bindingId);
  }
  await syncAttachmentCachesFromReplica(queryClient, replicaStore);
  return bindingId;
}

/** Syncs all replica-projected non-document caches needed during offline hydration or online deltas. */
export async function syncNonDocCachesFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  entityTypes?: ReadonlySet<SyncEntityType>,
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
  if (!entityTypes || entityTypes.has("entity_attachment") || entityTypes.has("attachment_meta")) {
    await syncAttachmentCachesFromReplica(queryClient, replicaStore, undefined, options);
  }
}
