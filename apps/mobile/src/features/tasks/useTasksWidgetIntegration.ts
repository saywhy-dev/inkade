import {
  asTaskId,
  formatMinutesAsHm,
  ignoreExpectedError,
  isTaskCompleted,
  type TaskId,
  type TaskRecord,
  TASK_SCHEDULED_STATES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, isInkadeApiError } from "@inkade/sdk";
import { useLocalFirstTaskMutations } from "@inkade/client-runtime";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { formatErrorMessage } from "../../lib/errors.ts";
import { purgeStagedShareIntentsOnSessionChange } from "../../lib/staged-share-intent.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { readLocalVaultTasks, useLocalVaultReplicaValue } from "../../shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
import {
  applyWidgetTaskToggleAction,
  clearAllWidgetSnapshots,
  getWidgetSnapshotEpoch,
  isValidWidgetActionProofFormat,
  syncWidgetSnapshot,
  type BuildWidgetSnapshotInput,
  type WidgetSnapshotTaskInput,
} from "../../shell/widget-snapshot.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useInfiniteMobileTasks } from "./useInfiniteMobileTasks.ts";
import { useTodayLocalIso } from "./useTodayLocalIso.ts";

export interface UseTasksWidgetIntegrationParams {
  readonly widgetAction?: string | undefined;
  readonly expectedCompleted?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly widgetError?: string | undefined;
  readonly taskId?: string | undefined;
  readonly proof?: string | undefined;
}

let primaryWidgetSyncCount = 0;
const primarySyncListeners = new Set<() => void>();
let sharedLastPublishedEpoch = -1;
let sharedLastPublishedSig: string | null = null;
let pendingPublishEpoch = -1;
let pendingPublishSig: string | null = null;
let pendingPublishInput: BuildWidgetSnapshotInput | null = null;
let publishScheduled = false;

function subscribePrimaryWidgetSync(listener: () => void): () => void {
  primarySyncListeners.add(listener);
  return () => {
    primarySyncListeners.delete(listener);
  };
}

function hasPrimaryWidgetSync(): boolean {
  return primaryWidgetSyncCount > 0;
}

function notifyPrimarySyncListeners(): void {
  for (const listener of primarySyncListeners) {
    listener();
  }
}

function resetWidgetSnapshotPublishState(): void {
  sharedLastPublishedEpoch = -1;
  sharedLastPublishedSig = null;
  pendingPublishEpoch = -1;
  pendingPublishSig = null;
  pendingPublishInput = null;
}

function publishWidgetSnapshotIfChanged(input: BuildWidgetSnapshotInput): void {
  const epoch = getWidgetSnapshotEpoch();
  const sig = JSON.stringify([input.workspaceId, input.workspaceName, input.tasks]);
  if (sharedLastPublishedEpoch === epoch && sharedLastPublishedSig === sig) return;
  if (pendingPublishEpoch === epoch && pendingPublishSig === sig) return;
  pendingPublishEpoch = epoch;
  pendingPublishSig = sig;
  pendingPublishInput = input;
  if (publishScheduled) return;
  publishScheduled = true;
  queueMicrotask(() => {
    publishScheduled = false;
    const nextInput = pendingPublishInput;
    const nextEpoch = pendingPublishEpoch;
    const nextSig = pendingPublishSig;
    pendingPublishInput = null;
    pendingPublishEpoch = -1;
    pendingPublishSig = null;
    if (!nextInput || nextSig === null) return;
    if (nextEpoch !== getWidgetSnapshotEpoch()) return;
    if (sharedLastPublishedEpoch === nextEpoch && sharedLastPublishedSig === nextSig) return;
    sharedLastPublishedEpoch = nextEpoch;
    sharedLastPublishedSig = nextSig;
    void syncWidgetSnapshot(nextInput).catch((err) => {
      console.warn("[widget-snapshot] failed syncing widget snapshot", err);
    });
  });
}

function firstSearchParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

function isTaskNotFoundError(err: unknown): boolean {
  if (isInkadeApiError(err)) {
    return err.status === 404 || err.code === "NOT_FOUND";
  }
  if (err && typeof err === "object") {
    const candidate = err as { readonly status?: unknown; readonly code?: unknown };
    return candidate.status === 404 || candidate.code === "NOT_FOUND";
  }
  return false;
}

function projectWidgetTaskInputs(tasks: readonly TaskRecord[]): WidgetSnapshotTaskInput[] {
  return tasks.map((task) => ({
    taskId: task.id,
    title: task.title,
    completed: isTaskCompleted(task),
    scheduledSlot:
      typeof task.scheduledStartMin === "number"
        ? formatMinutesAsHm(task.scheduledStartMin)
        : task.scheduledSlot,
  }));
}

function resolveWorkspaceDisplay(params: {
  readonly isLocalOnly: boolean;
  readonly activeLocalVaultId: string | null;
  readonly storeActiveWorkspaceId: string | null;
  readonly connection: ReturnType<typeof useAppStore.getState>["connection"];
  readonly localVaultTitle: string;
}): { readonly workspaceId: string | null; readonly workspaceName: string } {
  if (params.isLocalOnly) {
    const localId = params.activeLocalVaultId;
    return {
      workspaceId: localId && localId.length > 0 ? localId : "local_vault",
      workspaceName: params.localVaultTitle,
    };
  }
  if (params.connection.status !== "connected") {
    return { workspaceId: null, workspaceName: "Inkade" };
  }
  const whoami = params.connection.whoami;
  const workspaceId =
    params.storeActiveWorkspaceId && params.storeActiveWorkspaceId.length > 0
      ? params.storeActiveWorkspaceId
      : whoami.workspaceId;
  const matched = whoami.workspaces?.find((item) => item.workspaceId === workspaceId);
  return {
    workspaceId,
    workspaceName: matched ? matched.name : "Inkade",
  };
}

function clearWidgetRouteParams(router: ReturnType<typeof useRouter>): void {
  router.setParams({
    taskId: undefined,
    commentId: undefined,
    widgetAction: undefined,
    expectedCompleted: undefined,
    workspaceId: undefined,
    widgetError: undefined,
    proof: undefined,
  });
}

/**
 * Always-mounted widget snapshot synchronizer (invoked from `(tabs)/_layout.tsx` so cold starts
 * landing on Daily/Inbox/Library populate Android AppWidget / iOS WidgetKit snapshots immediately,
 * without waiting for the lazy Tasks tab to mount).
 */
function mergeTasksByVersion(
  primary: readonly TaskRecord[],
  secondary: readonly TaskRecord[],
): TaskRecord[] {
  const byId = new Map<string, TaskRecord>();
  for (const item of primary) {
    if (shouldReplaceTask(byId.get(item.id), item)) {
      byId.set(item.id, item);
    }
  }
  for (const item of secondary) {
    if (shouldReplaceTask(byId.get(item.id), item)) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()];
}

export function useMobileWidgetSnapshotSync(): {
  readonly workspaceInfo: { readonly workspaceId: string | null; readonly workspaceName: string };
  readonly liveTodayTasks: readonly TaskRecord[];
} {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const localVaultSession = useOptionalLocalVaultSession();
  const sessionMode = useAppStore((s) => s.sessionMode);
  const isLocalOnly = sessionMode === "local_only";
  const connection = useAppStore((s) => s.connection);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const activeLocalVaultId = useAppStore((s) => s.activeLocalVaultId);
  const storeActiveWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);

  const isConnected = connection.status === "connected";
  const todayIso = useTodayLocalIso();

  const todayTasksQuery = useInfiniteMobileTasks(
    {
      scheduledDate: todayIso,
      includeCompleted: true,
    },
    { enabled: !isLocalOnly && isConnected },
  );

  const localTodayReader = useCallback(
    async (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) => {
      const scheduled = await readLocalVaultTasks(replica, {
        scheduledState: TASK_SCHEDULED_STATES.byKey.Scheduled,
        includeCompleted: true,
      });
      return scheduled.filter((task) => task.scheduledDate === todayIso);
    },
    [todayIso],
  );
  const localTodayTasks = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localTodayReader,
    [],
    `widget-today:${todayIso}`,
  );

  useEffect(() => {
    primaryWidgetSyncCount += 1;
    notifyPrimarySyncListeners();
    return () => {
      primaryWidgetSyncCount = Math.max(0, primaryWidgetSyncCount - 1);
      notifyPrimarySyncListeners();
    };
  }, []);

  const prevSessionModeRef = useRef(sessionMode);
  useEffect(() => {
    const prev = prevSessionModeRef.current;
    prevSessionModeRef.current = sessionMode;
    if (prev !== sessionMode && (prev === "local_only" || sessionMode === "local_only")) {
      resetWidgetSnapshotPublishState();
      void clearAllWidgetSnapshots().catch((err) => {
        console.warn("[widget-snapshot] failed clearing snapshots on session change", err);
      });
      void purgeStagedShareIntentsOnSessionChange().catch((err) => {
        console.warn("[staged-share] failed purging staged shares on session change", err);
      });
    }
  }, [sessionMode]);

  const workspaceInfo = resolveWorkspaceDisplay({
    isLocalOnly,
    activeLocalVaultId,
    storeActiveWorkspaceId,
    connection,
    localVaultTitle: t("mobile.localVault.title"),
  });

  const liveTodayTasks = isLocalOnly
    ? localTodayTasks.data
    : mergeTasksByVersion(
        todayTasksQuery.tasks,
        readCachedTodayTasksFromQueryClient(queryClient, todayIso).tasks,
      );
  useEffect(() => {
    if (!workspaceInfo.workspaceId) return;
    if (!isLocalOnly && (!isConnected || sessionExpired || todayTasksQuery.isPending)) return;
    if (isLocalOnly && localTodayTasks.isPending) return;
    publishWidgetSnapshotIfChanged({
      workspaceId: workspaceInfo.workspaceId,
      workspaceName: workspaceInfo.workspaceName,
      tasks: projectWidgetTaskInputs(liveTodayTasks),
      lockscreenRedacted: false,
    });
  }, [
    isConnected,
    isLocalOnly,
    liveTodayTasks,
    localTodayTasks.isPending,
    sessionExpired,
    todayTasksQuery.isPending,
    workspaceInfo.workspaceId,
    workspaceInfo.workspaceName,
  ]);

  return { workspaceInfo, liveTodayTasks };
}

function isTaskRecordLike(value: unknown): value is TaskRecord {
  return Boolean(
    value &&
      typeof value === "object" &&
      "id" in value &&
      typeof value.id === "string" &&
      "title" in value &&
      typeof value.title === "string",
  );
}

function isWidgetTodaySourceQueryKey(queryKey: unknown, todayIso: string): boolean {
  if (!Array.isArray(queryKey) || queryKey[0] !== "inkade" || queryKey[1] !== "tasks") {
    return false;
  }
  const last: unknown = queryKey[queryKey.length - 1];
  if (typeof last === "number" && last === 1) {
    return false;
  }
  const filter: unknown = queryKey[2];
  if (!filter || typeof filter !== "object" || Array.isArray(filter)) {
    return true;
  }
  const params = filter as Readonly<Record<string, unknown>>;
  if (params.scheduledState === "unscheduled") return false;
  if (typeof params.scheduledDate === "string" && params.scheduledDate !== todayIso) return false;
  if (params.projectId !== undefined || params.spaceId !== undefined) return false;
  if (params.statusId !== undefined || params.search !== undefined) return false;
  return true;
}

function shouldReplaceTask(existing: TaskRecord | undefined, candidate: TaskRecord): boolean {
  if (!existing) return true;
  if (candidate.version !== existing.version) {
    return candidate.version > existing.version;
  }
  return candidate.updatedAt >= existing.updatedAt;
}

function collectTasksFromUnknown(value: unknown, byId: Map<string, TaskRecord>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isTaskRecordLike(item) && shouldReplaceTask(byId.get(item.id), item)) {
        byId.set(item.id, item);
      }
    }
    return;
  }
  if (!value || typeof value !== "object") return;
  if ("pages" in value && Array.isArray(value.pages)) {
    for (const page of value.pages) {
      collectTasksFromUnknown(page, byId);
    }
    return;
  }
  if ("tasks" in value && Array.isArray(value.tasks)) {
    collectTasksFromUnknown(value.tasks, byId);
  }
}

function readCachedTodayTasksFromQueryClient(
  queryClient: ReturnType<typeof useQueryClient>,
  todayIso: string,
): { readonly hasLoaded: boolean; readonly tasks: TaskRecord[] } {
  const entries = queryClient.getQueriesData<unknown>({ queryKey: ["inkade", "tasks"] });
  const byId = new Map<string, TaskRecord>();
  let hasLoaded = false;
  for (const [queryKey, data] of entries) {
    if (!isWidgetTodaySourceQueryKey(queryKey, todayIso)) continue;
    if (data === undefined || data === null || typeof data !== "object") continue;
    hasLoaded = true;
    collectTasksFromUnknown(data, byId);
  }
  const todayTasks = [...byId.values()].filter((task) => task.scheduledDate === todayIso);
  return { hasLoaded, tasks: todayTasks };
}

function readCachedTaskByIdFromQueryClient(
  queryClient: ReturnType<typeof useQueryClient>,
  taskId: TaskId,
): TaskRecord | null {
  const entries = queryClient.getQueriesData<unknown>({ queryKey: ["inkade", "tasks"] });
  const byId = new Map<string, TaskRecord>();
  for (const [, data] of entries) {
    if (data === undefined || data === null || typeof data !== "object") continue;
    collectTasksFromUnknown(data, byId);
  }
  const found = byId.get(taskId);
  if (found) return found;
  return null;
}

/**
 * Connects Android AppWidget / iOS WidgetKit snapshots and idempotent toggle actions directly to
 * the live mobile Tasks data source. When `useMobileWidgetSnapshotSync` is mounted, it owns
 * snapshot writes exclusively; otherwise this hook falls back to observing cached today-eligible
 * task queries without issuing an extra `/api/v1/tasks` request alongside `NativeTasksList`.
 */
export function useTasksWidgetIntegration(params: UseTasksWidgetIntegrationParams): void {
  const router = useRouter();
  const routeParams = useLocalSearchParams<{ readonly proof?: string | string[] }>();
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const sdkCtx = useOptionalInkadeSdkContext();
  const taskMutations = useLocalFirstTaskMutations();
  const localVaultSession = useOptionalLocalVaultSession();
  const hasPrimaryWriter = useSyncExternalStore(
    subscribePrimaryWidgetSync,
    hasPrimaryWidgetSync,
    hasPrimaryWidgetSync,
  );

  const sessionMode = useAppStore((s) => s.sessionMode);
  const isLocalOnly = sessionMode === "local_only";
  const connection = useAppStore((s) => s.connection);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const activeLocalVaultId = useAppStore((s) => s.activeLocalVaultId);
  const storeActiveWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const isConnected = connection.status === "connected";
  const todayIso = useTodayLocalIso();
  const taskWriteAccess = useMobileWriteAccess({ entityType: "task" });
  const canWriteTasks = isLocalOnly
    ? Boolean(localVaultSession?.principal.canWrite)
    : taskWriteAccess.canWrite;

  const localTodayReader = useCallback(
    async (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) => {
      const scheduled = await readLocalVaultTasks(replica, {
        scheduledState: TASK_SCHEDULED_STATES.byKey.Scheduled,
        includeCompleted: true,
      });
      return scheduled.filter((task) => task.scheduledDate === todayIso);
    },
    [todayIso],
  );
  const localTodayTasks = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled && !hasPrimaryWriter,
    localTodayReader,
    [],
    `widget-today:${todayIso}`,
  );

  const workspaceInfo = resolveWorkspaceDisplay({
    isLocalOnly,
    activeLocalVaultId,
    storeActiveWorkspaceId,
    connection,
    localVaultTitle: t("mobile.localVault.title"),
  });

  useEffect(() => {
    if (hasPrimaryWriter || !isLocalOnly || localTodayTasks.isPending || !workspaceInfo.workspaceId) {
      return;
    }
    publishWidgetSnapshotIfChanged({
      workspaceId: workspaceInfo.workspaceId,
      workspaceName: workspaceInfo.workspaceName,
      tasks: projectWidgetTaskInputs(localTodayTasks.data),
      lockscreenRedacted: false,
    });
  }, [
    hasPrimaryWriter,
    isLocalOnly,
    localTodayTasks.data,
    localTodayTasks.isPending,
    workspaceInfo.workspaceId,
    workspaceInfo.workspaceName,
  ]);

  useEffect(() => {
    if (hasPrimaryWriter || isLocalOnly || !isConnected || sessionExpired || !workspaceInfo.workspaceId) {
      return;
    }
    const workspaceId = workspaceInfo.workspaceId;
    const workspaceName = workspaceInfo.workspaceName;
    const syncRemoteFromCache = () => {
      const snapshot = readCachedTodayTasksFromQueryClient(queryClient, todayIso);
      if (!snapshot.hasLoaded) return;
      publishWidgetSnapshotIfChanged({
        workspaceId,
        workspaceName,
        tasks: projectWidgetTaskInputs(snapshot.tasks),
        lockscreenRedacted: false,
      });
    };
    syncRemoteFromCache();
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" && event.type !== "added" && event.type !== "removed") return;
      if (isWidgetTodaySourceQueryKey(event.query.queryKey, todayIso)) {
        syncRemoteFromCache();
      }
    });
  }, [
    hasPrimaryWriter,
    isConnected,
    isLocalOnly,
    queryClient,
    sessionExpired,
    todayIso,
    workspaceInfo.workspaceId,
    workspaceInfo.workspaceName,
  ]);

  const rawProofInput =
    params.proof !== undefined ? params.proof : firstSearchParam(routeParams.proof);
  const rawProof = rawProofInput?.trim();
  const handledWidgetSigRef = useRef<string | null>(null);
  useEffect(() => {
    const rawError = params.widgetError?.trim();
    const rawAction = params.widgetAction?.trim();
    const rawTaskId = params.taskId?.trim();
    const rawExpected = params.expectedCompleted?.trim();
    const rawWorkspaceId = params.workspaceId?.trim();

    if (!rawError && !rawAction) {
      handledWidgetSigRef.current = null;
      return;
    }

    if (rawError) {
      const errSig = `err:${rawError}`;
      if (handledWidgetSigRef.current === errSig) return;
      handledWidgetSigRef.current = errSig;
      clearWidgetRouteParams(router);
      showToast({
        message:
          rawError === "workspace_mismatch"
            ? t("mobile.shell.widgetWorkspaceMismatch")
            : t("mobile.shell.widgetActionFailed"),
        tone: "warning",
      });
      return;
    }

    if (
      rawAction !== "toggle-task" ||
      !rawTaskId ||
      !rawWorkspaceId ||
      (rawExpected !== "true" && rawExpected !== "false") ||
      !isValidWidgetActionProofFormat(rawProof)
    ) {
      const invalidSig = `invalid:${rawAction}:${rawTaskId}:${rawExpected}:${rawWorkspaceId}:${rawProof}`;
      if (handledWidgetSigRef.current === invalidSig) return;
      handledWidgetSigRef.current = invalidSig;
      clearWidgetRouteParams(router);
      showToast({ message: t("mobile.shell.widgetActionFailed"), tone: "warning" });
      return;
    }

    const actionSig = `toggle:${rawTaskId}:${rawExpected}:${rawWorkspaceId}:${rawProof}`;
    if (handledWidgetSigRef.current === actionSig) return;
    handledWidgetSigRef.current = actionSig;
    clearWidgetRouteParams(router);

    const taskId: TaskId = asTaskId(rawTaskId);
    const expectedCompleted = rawExpected === "true";
    const isAuthenticated = isLocalOnly || (isConnected && !sessionExpired);

    const resolveTargetTask = async (): Promise<TaskRecord | null> => {
      if (isLocalOnly) {
        const cachedLocal = localTodayTasks.data.find((item) => item.id === taskId);
        if (cachedLocal) return cachedLocal;
        if (!localVaultSession) return null;
        const allLocal = await readLocalVaultTasks(localVaultSession.observedReplicaStore, {
          includeCompleted: true,
        });
        const matchedLocal = allLocal.find((item) => item.id === taskId);
        if (matchedLocal) return matchedLocal;
        return null;
      }
      const cached = readCachedTaskByIdFromQueryClient(queryClient, taskId);
      if (cached) return cached;
      if (!sdkCtx?.client) return null;
      try {
        return await sdkCtx.client.tasks.get(taskId);
      } catch (err) {
        if (isTaskNotFoundError(err)) {
          ignoreExpectedError(err, "not_found");
          return null;
        }
        throw err;
      }
    };

    void (async () => {
      let resolvedTask: TaskRecord | null = null;
      try {
        const result = await applyWidgetTaskToggleAction(
          {
            action: "toggle-task",
            taskId,
            expectedCompleted,
            workspaceId: rawWorkspaceId,
            proof: rawProof,
          },
          {
            activeWorkspaceId: workspaceInfo.workspaceId,
            isAuthenticated,
            isReadOnly: !canWriteTasks,
            getCurrentCompleted: async () => {
              resolvedTask = await resolveTargetTask();
              if (!resolvedTask) return null;
              return isTaskCompleted(resolvedTask);
            },
            setTaskCompleted: async (targetTaskId, completed) => {
              if (isLocalOnly && localVaultSession) {
                await localVaultSession.writer.toggleTaskCompleted(targetTaskId, completed);
                return;
              }
              await taskMutations.complete.mutateAsync({
                taskId: asTaskId(targetTaskId),
                completed,
                ...(resolvedTask ? { baseVersion: resolvedTask.version } : {}),
              });
              void Promise.all(inkadeInvalidations.taskChanged(queryClient, asTaskId(targetTaskId))).catch(
                (invErr) => {
                  ignoreExpectedError(invErr, "optimistic_secondary");
                },
              );
            },
          },
        );
        if (result.applied) {
          showToast({ message: result.message, tone: "success" });
        } else if (result.reason === "workspace_mismatch") {
          const mismatchMsg = result.message
            ? result.message
            : t("mobile.shell.widgetWorkspaceMismatch");
          showToast({
            message: mismatchMsg,
            tone: "warning",
          });
        } else if (result.reason === "unauthorized" || result.reason === "task_not_found") {
          showToast({ message: t("mobile.shell.widgetActionFailed"), tone: "warning" });
        }
      } catch (err) {
        showToast({ message: formatErrorMessage(err, t), tone: "error" });
      }
    })();
  }, [
    canWriteTasks,
    isConnected,
    isLocalOnly,
    localTodayTasks.data,
    localVaultSession,
    params.expectedCompleted,
    params.taskId,
    params.widgetAction,
    params.widgetError,
    params.workspaceId,
    queryClient,
    rawProof,
    router,
    sdkCtx?.client,
    sessionExpired,
    showToast,
    t,
    taskMutations.complete,
    workspaceInfo.workspaceId,
  ]);
}
