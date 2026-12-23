import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  DOCUMENT_KINDS,
  encodeFilterRulesToParam,
  ID_PREFIXES,
  isPrefixedId,
  isValidDailyDate,
  normalizeFilterRules,
  SAVED_VIEW_TASK_STATUS_FILTERS,
  TASK_FILTER_RULE_DIMENSIONS,
  TASKS_GROUP_FILTERS,
  TASKS_STATUS_FILTERS,
  type DocumentRecord,
  type PaginatedDocumentListResponse,
  type TaskFilterRuleDimension,
  type TaskRecord,
} from "@inkade/core";
import { inkadeQueryKeys, type ListDocumentsParams, type ListTasksParams } from "@inkade/sdk";
import {
  isRealtimeReplicaFresh,
  readReplicaDailyOutline,
  readReplicaDocument,
  readReplicaDocumentPage,
  readReplicaDocuments,
  readReplicaOutlineNodes,
  readReplicaProjectsWithTaskStats,
  readReplicaProjectWithTaskStats,
  readReplicaSpaces,
  readReplicaTaskPage,
} from "@inkade/client-runtime";
import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";
import { getTodayDailyDate } from "../features/shell/dates.ts";
import { usePreferencesStore } from "../features/shell/preferences-store.ts";
import type {
  LibrarySearchParams,
  TasksSearchParams,
} from "../features/shell/route-search.ts";
import type { SpaceSearchParams } from "../features/spaces/space-search.ts";
import type { WebRouterContext, WebRouterReplicaStore } from "./router-context.ts";

interface TaskListPage {
  readonly tasks: readonly TaskRecord[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextCursor?: string | null | undefined;
  readonly complete?: boolean | undefined;
}

interface ReadyReplicaTarget {
  readonly queryClient: QueryClient;
  readonly replicaStore: WebRouterReplicaStore;
  readonly fresh: boolean;
  readonly bootstrapComplete: boolean;
}

const PRELOAD_LIBRARY_PAGE_SIZE = 100;
const PRELOAD_TASKS_PAGE_SIZE = 200;

function resolveReadyReplica(context: WebRouterContext): ReadyReplicaTarget | null {
  const queryClient = context.queryClient;
  if (!queryClient) return null;
  const syncCtx = context.getSyncContext();
  const replicaStore = context.getReplicaStore() ?? syncCtx?.replicaStore ?? null;
  if (!replicaStore) return null;
  if (syncCtx) {
    const engineState = syncCtx.engine?.getState();
    if (
      engineState?.protocolMismatchBlocked ||
      engineState?.protocolMismatch?.blocked ||
      engineState?.phase === "revoked" ||
      engineState?.phase === "paused_session_expired"
    ) {
      return null;
    }
  }
  return {
    queryClient,
    replicaStore,
    fresh: syncCtx ? isRealtimeReplicaFresh(syncCtx) : false,
    bootstrapComplete: syncCtx?.engine?.getState().bootstrapComplete === true,
  };
}

async function ensureReplicaQueryData<T>(
  ready: ReadyReplicaTarget,
  queryKey: QueryKey,
  read: () => Promise<T | null | undefined>,
): Promise<void> {
  try {
    const existing = ready.queryClient.getQueryState(queryKey);
    if (existing?.data !== undefined && !existing.isInvalidated) {
      return;
    }
    const resolved = await read();
    if (resolved === null || resolved === undefined) {
      return;
    }
    await ready.queryClient.ensureQueryData({
      queryKey,
      queryFn: () => Promise.resolve(resolved),
      staleTime: ready.fresh ? Infinity : 0,
    });
  } catch {
    // intentional-fallback: route preload is speculative and must never toast or poison query cache.
  }
}

async function ensureReplicaInfiniteData<TPage>(
  ready: ReadyReplicaTarget,
  queryKey: QueryKey,
  readFirstPage: () => Promise<TPage | null | undefined>,
  getNextPageParam: (lastPage: TPage) => string | undefined,
): Promise<void> {
  try {
    const existing = ready.queryClient.getQueryState<InfiniteData<TPage, string | null>>(queryKey);
    if (existing?.data !== undefined && !existing.isInvalidated) {
      return;
    }
    const firstPage = await readFirstPage();
    if (firstPage === null || firstPage === undefined) {
      return;
    }
    await ready.queryClient.ensureInfiniteQueryData({
      queryKey,
      initialPageParam: null as string | null,
      getNextPageParam,
      queryFn: () => Promise.resolve(firstPage),
      staleTime: ready.fresh ? Infinity : 0,
    });
  } catch {
    // intentional-fallback: route preload is speculative and must never toast or poison query cache.
  }
}

function warmSpaces(ready: ReadyReplicaTarget): Promise<void> {
  return ensureReplicaQueryData(ready, inkadeQueryKeys.spaces(false), () =>
    readReplicaSpaces(ready.replicaStore),
  );
}

function buildLibraryPreloadFilter(
  search: LibrarySearchParams,
  lockedSpaceId?: LibrarySearchParams["spaceId"],
): ListDocumentsParams {
  const effectiveSpaceId = lockedSpaceId ?? search.spaceId;
  return {
    ...(effectiveSpaceId ? { spaceId: effectiveSpaceId } : {}),
    ...(search.kind ? { kind: search.kind } : {}),
    ...(search.tag ? { tag: search.tag } : {}),
    ...(search.pinnedOnly ? { pinnedOnly: true } : {}),
    ...(search.unreadOnly ? { unreadOnly: true } : {}),
    ...(search.q ? { q: search.q } : {}),
  };
}

function buildDefaultTaskFilter(search: TasksSearchParams): ListTasksParams {
  const taskPrefs = usePreferencesStore.getState().preferences.tasks;
  const prefStatus = search.status ?? taskPrefs.statusFilter;
  const statusFilter =
    prefStatus === TASKS_STATUS_FILTERS.byKey.Done
      ? SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed
      : prefStatus;
  const groupFilter = search.group ?? taskPrefs.groupFilter;
  const rules: Array<{ readonly dimId: TaskFilterRuleDimension; readonly operator: "is"; readonly values: readonly string[] }> = [];
  if (statusFilter !== SAVED_VIEW_TASK_STATUS_FILTERS.byKey.All) {
    rules.push({ dimId: TASK_FILTER_RULE_DIMENSIONS.byKey.Status, operator: "is", values: [statusFilter] });
  }
  const dateBucket =
    groupFilter === TASKS_GROUP_FILTERS.byKey.Today ||
    groupFilter === TASKS_GROUP_FILTERS.byKey.Overdue ||
    groupFilter === TASKS_GROUP_FILTERS.byKey.Anytime
      ? groupFilter
      : null;
  if (dateBucket) {
    rules.push({ dimId: TASK_FILTER_RULE_DIMENSIONS.byKey.Date, operator: "is", values: [dateBucket] });
  }
  if (groupFilter === TASKS_GROUP_FILTERS.byKey.Ade) {
    rules.push({ dimId: TASK_FILTER_RULE_DIMENSIONS.byKey.Ade, operator: "is", values: ["true"] });
  }
  const encodedRules = encodeFilterRulesToParam(normalizeFilterRules(rules));
  const query = search.q?.trim() ?? "";
  return {
    includeCompleted: true,
    ...(search.space ? { spaceId: search.space } : {}),
    ...(search.project ? { projectId: search.project } : {}),
    ...(search.statusId ? { statusId: search.statusId } : {}),
    ...(search.priority ? { priority: search.priority } : {}),
    ...(search.tag ? { tag: search.tag } : {}),
    ...(query ? { q: query } : {}),
    ...(encodedRules ? { filterRules: encodedRules } : {}),
    ...(dateBucket ? { dateBucket, today: getTodayDailyDate() } : {}),
  };
}

export async function preloadDailyRoute(
  context: WebRouterContext,
  options: { readonly date?: string | undefined; readonly searchStr?: string | undefined } = {},
): Promise<void> {
  const queryDate = options.searchStr
    ? new URLSearchParams(options.searchStr).get("date")
    : null;
  if (queryDate !== null && !isValidDailyDate(queryDate)) {
    return;
  }
  const targetDate = options.date ?? queryDate ?? getTodayDailyDate();
  if (!isValidDailyDate(targetDate)) {
    return;
  }
  const ready = resolveReadyReplica(context);
  if (!ready) return;

  await ensureReplicaQueryData(ready, inkadeQueryKeys.dailyOutline(targetDate), () =>
    readReplicaDailyOutline(ready.replicaStore, targetDate),
  );
}

export async function preloadTasksRoute(
  context: WebRouterContext,
  search: TasksSearchParams,
): Promise<void> {
  const ready = resolveReadyReplica(context);
  if (!ready) return;
  const taskFilter = buildDefaultTaskFilter(search);

  await Promise.all([
    warmSpaces(ready),
    ensureReplicaQueryData(ready, inkadeQueryKeys.projects({}), () =>
      readReplicaProjectsWithTaskStats(ready.replicaStore, {}),
    ),
    ensureReplicaInfiniteData<TaskListPage>(
      ready,
      [...inkadeQueryKeys.tasks(taskFilter), "infinite"],
      () =>
        readReplicaTaskPage(ready.replicaStore, {
          ...taskFilter,
          limit: PRELOAD_TASKS_PAGE_SIZE,
        }),
      (lastPage) => (lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined),
    ),
  ]);
}

export async function preloadProjectsRoute(context: WebRouterContext): Promise<void> {
  const ready = resolveReadyReplica(context);
  if (!ready) return;

  await Promise.all([
    warmSpaces(ready),
    ensureReplicaQueryData(ready, inkadeQueryKeys.projects({}), () =>
      readReplicaProjectsWithTaskStats(ready.replicaStore, {}),
    ),
  ]);
}

export async function preloadProjectDetailRoute(
  context: WebRouterContext,
  projectId: string,
): Promise<void> {
  if (!isPrefixedId(ID_PREFIXES.project, projectId)) return;
  const ready = resolveReadyReplica(context);
  if (!ready) return;
  const typedProjectId = asProjectId(projectId);

  await ensureReplicaQueryData(ready, inkadeQueryKeys.project(typedProjectId), () =>
    readReplicaProjectWithTaskStats(ready.replicaStore, typedProjectId),
  );
}

export async function preloadInboxRoute(context: WebRouterContext): Promise<void> {
  const ready = resolveReadyReplica(context);
  if (!ready) return;

  await Promise.all([
    warmSpaces(ready),
    ensureReplicaQueryData(ready, inkadeQueryKeys.documents({ limit: 300 }), () =>
      readReplicaDocuments(ready.replicaStore, { limit: 300 }),
    ),
  ]);
}

export async function preloadLibraryRoute(
  context: WebRouterContext,
  search: LibrarySearchParams,
): Promise<void> {
  const ready = resolveReadyReplica(context);
  if (!ready) return;
  const serverFilter = buildLibraryPreloadFilter(search);

  await Promise.all([
    warmSpaces(ready),
    ensureReplicaInfiniteData<PaginatedDocumentListResponse>(
      ready,
      inkadeQueryKeys.infiniteDocuments(serverFilter),
      () =>
        readReplicaDocumentPage(
          ready.replicaStore,
          serverFilter,
          null,
          PRELOAD_LIBRARY_PAGE_SIZE,
          ready.bootstrapComplete,
        ),
      (lastPage) => (lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined),
    ),
  ]);
}

export async function preloadSpaceRoute(
  context: WebRouterContext,
  spaceId: string,
  search: SpaceSearchParams,
): Promise<void> {
  if (!isPrefixedId(ID_PREFIXES.space, spaceId)) return;
  const ready = resolveReadyReplica(context);
  if (!ready) return;
  const typedSpaceId = asSpaceId(spaceId);
  const serverFilter = buildLibraryPreloadFilter(search, typedSpaceId);

  await Promise.all([
    warmSpaces(ready),
    ensureReplicaQueryData(
      ready,
      inkadeQueryKeys.projects({ spaceId: typedSpaceId, includeArchived: false }),
      () =>
        readReplicaProjectsWithTaskStats(ready.replicaStore, {
          spaceId: typedSpaceId,
          includeArchived: false,
        }),
    ),
    ensureReplicaInfiniteData<PaginatedDocumentListResponse>(
      ready,
      inkadeQueryKeys.infiniteDocuments(serverFilter),
      () =>
        readReplicaDocumentPage(
          ready.replicaStore,
          serverFilter,
          null,
          PRELOAD_LIBRARY_PAGE_SIZE,
          ready.bootstrapComplete,
        ),
      (lastPage) => (lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined),
    ),
  ]);
}

export async function preloadDocumentRoute(
  context: WebRouterContext,
  docId: string,
): Promise<void> {
  if (!isPrefixedId(ID_PREFIXES.document, docId)) return;
  const ready = resolveReadyReplica(context);
  if (!ready) return;
  const typedDocId = asDocumentId(docId);

  try {
    const existingDoc = ready.queryClient.getQueryData<DocumentRecord>(
      inkadeQueryKeys.document(typedDocId),
    );
    const doc =
      existingDoc ??
      (await readReplicaDocument(ready.replicaStore, typedDocId));
    if (!doc || doc.trashedAt !== null) {
      return;
    }
    await ensureReplicaQueryData(ready, inkadeQueryKeys.document(typedDocId), () =>
      Promise.resolve(doc),
    );
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
      await ensureReplicaQueryData(ready, inkadeQueryKeys.outlineNodes(typedDocId), () =>
        readReplicaOutlineNodes(ready.replicaStore, typedDocId),
      );
    }
  } catch {
    // intentional-fallback: unauthorized/missing/broken replica reads abort silently without mutating state.
  }
}
