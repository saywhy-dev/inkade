import {
  asTaskId,
  formatMinutesAsHm,
  ignoreExpectedError,
  isTaskCompleted,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useLocalFirstTaskMutations, useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { formatErrorMessage } from "../../lib/errors.ts";
import { purgeStagedShareIntentsOnSessionChange } from "../../lib/staged-share-intent.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { readLocalVaultTasks, useLocalVaultReplicaValue } from "../../shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
import {
  applyWidgetTaskToggleAction,
  clearAllWidgetSnapshots,
  syncWidgetSnapshot,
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
    return {
      workspaceId: params.activeLocalVaultId ? params.activeLocalVaultId : "local_vault",
      workspaceName: params.localVaultTitle,
    };
  }
  if (params.connection.status !== "connected") {
    return { workspaceId: null, workspaceName: "Inkade" };
  }
  const whoami = params.connection.whoami;
  const workspaceId = params.storeActiveWorkspaceId
    ? params.storeActiveWorkspaceId
    : whoami.workspaceId;
  const workspaces = whoami.workspaces ? whoami.workspaces : [];
  const matched = workspaces.find((item) => item.workspaceId === workspaceId);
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
  });
}

/**
 * Always-mounted widget snapshot synchronizer (invoked from `(tabs)/_layout.tsx` so cold starts
 * landing on Daily/Inbox/Library populate Android AppWidget / iOS WidgetKit snapshots immediately,
 * without waiting for the lazy Tasks tab to mount).
 */
export function useMobileWidgetSnapshotSync(): {
  readonly workspaceInfo: { readonly workspaceId: string | null; readonly workspaceName: string };
  readonly liveTodayTasks: readonly TaskRecord[];
} {
  const { t } = useInkadeTranslation();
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
        scheduledState: "scheduled",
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

  const prevSessionModeRef = useRef(sessionMode);
  const lastSyncSigRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevSessionModeRef.current;
    prevSessionModeRef.current = sessionMode;
    if (prev !== sessionMode && (prev === "local_only" || sessionMode === "local_only")) {
      lastSyncSigRef.current = null;
      void clearAllWidgetSnapshots();
      void purgeStagedShareIntentsOnSessionChange();
    }
  }, [sessionMode]);

  const workspaceInfo = resolveWorkspaceDisplay({
    isLocalOnly,
    activeLocalVaultId,
    storeActiveWorkspaceId,
    connection,
    localVaultTitle: t("mobile.localVault.title"),
  });

  const liveTodayTasks = isLocalOnly ? localTodayTasks.data : todayTasksQuery.tasks;
  useEffect(() => {
    if (!workspaceInfo.workspaceId) return;
    if (!isLocalOnly && (!isConnected || sessionExpired || todayTasksQuery.isPending)) return;
    if (isLocalOnly && localTodayTasks.isPending) return;
    const projected = projectWidgetTaskInputs(liveTodayTasks);
    const sig = JSON.stringify([workspaceInfo.workspaceId, workspaceInfo.workspaceName, projected]);
    if (lastSyncSigRef.current === sig) return;
    lastSyncSigRef.current = sig;
    void syncWidgetSnapshot({
      workspaceId: workspaceInfo.workspaceId,
      workspaceName: workspaceInfo.workspaceName,
      tasks: projected,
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

function isTasksQueryKey(queryKey: unknown): boolean {
  return Array.isArray(queryKey) && queryKey[0] === "inkade" && queryKey[1] === "tasks";
}

function collectTasksFromUnknown(value: unknown, byId: Map<string, TaskRecord>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isTaskRecordLike(item)) byId.set(item.id, item);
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

function readCachedTasksFromQueryClient(
  queryClient: ReturnType<typeof useQueryClient>,
): { readonly hasLoaded: boolean; readonly tasks: TaskRecord[] } {
  const entries = queryClient.getQueriesData<unknown>({ queryKey: ["inkade", "tasks"] });
  const byId = new Map<string, TaskRecord>();
  let hasLoaded = false;
  for (const [, data] of entries) {
    if (data === undefined || data === null || typeof data !== "object") continue;
    hasLoaded = true;
    collectTasksFromUnknown(data, byId);
  }
  return { hasLoaded, tasks: [...byId.values()] };
}

/**
 * Connects Android AppWidget / iOS WidgetKit snapshots and idempotent toggle actions directly to
 * the live mobile Tasks data source (supporting both online/replica-first and `local_only` modes)
 * without issuing a duplicate `/api/v1/tasks` page request alongside `NativeTasksList`.
 */
export function useTasksWidgetIntegration(params: UseTasksWidgetIntegrationParams): void {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const sdkCtx = useOptionalInkadeSdkContext();
  const taskMutations = useLocalFirstTaskMutations();
  const localVaultSession = useOptionalLocalVaultSession();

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
        scheduledState: "scheduled",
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

  const workspaceInfo = resolveWorkspaceDisplay({
    isLocalOnly,
    activeLocalVaultId,
    storeActiveWorkspaceId,
    connection,
    localVaultTitle: t("mobile.localVault.title"),
  });

  const lastSyncSigRef = useRef<string | null>(null);
  const syncSnapshotIfChanged = useCallback(
    (todayTasks: readonly TaskRecord[]) => {
      if (!workspaceInfo.workspaceId) return;
      const projected = projectWidgetTaskInputs(todayTasks);
      const sig = JSON.stringify([workspaceInfo.workspaceId, workspaceInfo.workspaceName, projected]);
      if (lastSyncSigRef.current === sig) return;
      lastSyncSigRef.current = sig;
      void syncWidgetSnapshot({
        workspaceId: workspaceInfo.workspaceId,
        workspaceName: workspaceInfo.workspaceName,
        tasks: projected,
        lockscreenRedacted: false,
      });
    },
    [workspaceInfo.workspaceId, workspaceInfo.workspaceName],
  );

  useEffect(() => {
    if (!isLocalOnly || localTodayTasks.isPending) return;
    syncSnapshotIfChanged(localTodayTasks.data);
  }, [isLocalOnly, localTodayTasks.data, localTodayTasks.isPending, syncSnapshotIfChanged]);

  useEffect(() => {
    if (isLocalOnly || !isConnected || sessionExpired) return;
    const syncRemoteFromCache = () => {
      const snapshot = readCachedTasksFromQueryClient(queryClient);
      if (!snapshot.hasLoaded) return;
      syncSnapshotIfChanged(snapshot.tasks.filter((task) => task.scheduledDate === todayIso));
    };
    syncRemoteFromCache();
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" && event.type !== "added" && event.type !== "removed") return;
      if (isTasksQueryKey(event.query.queryKey)) {
        syncRemoteFromCache();
      }
    });
  }, [isConnected, isLocalOnly, queryClient, sessionExpired, syncSnapshotIfChanged, todayIso]);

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

    if (rawAction !== "toggle-task" || !rawTaskId || !rawWorkspaceId) {
      const invalidSig = `invalid:${rawAction}:${rawTaskId}:${rawWorkspaceId}`;
      if (handledWidgetSigRef.current === invalidSig) return;
      handledWidgetSigRef.current = invalidSig;
      clearWidgetRouteParams(router);
      showToast({ message: t("mobile.shell.widgetActionFailed"), tone: "warning" });
      return;
    }

    if (rawExpected !== "true" && rawExpected !== "false") {
      const invalidExpectedSig = `invalid-expected:${rawTaskId}:${rawExpected}`;
      if (handledWidgetSigRef.current === invalidExpectedSig) return;
      handledWidgetSigRef.current = invalidExpectedSig;
      clearWidgetRouteParams(router);
      showToast({ message: t("mobile.shell.widgetActionFailed"), tone: "warning" });
      return;
    }

    const actionSig = `toggle:${rawTaskId}:${rawExpected}:${rawWorkspaceId}`;
    if (handledWidgetSigRef.current === actionSig) return;
    handledWidgetSigRef.current = actionSig;
    clearWidgetRouteParams(router);

    const taskId: TaskId = asTaskId(rawTaskId);
    const expectedCompleted = rawExpected === "true";
    const isAuthenticated = isLocalOnly || (isConnected && !sessionExpired);

    const resolveTargetTask = async (): Promise<TaskRecord | null> => {
      const cachedPool = isLocalOnly
        ? localTodayTasks.data
        : readCachedTasksFromQueryClient(queryClient).tasks;
      const cached = cachedPool.find((item) => item.id === taskId);
      if (cached) return cached;
      if (isLocalOnly && localVaultSession) {
        const allLocal = await readLocalVaultTasks(localVaultSession.observedReplicaStore, {
          includeCompleted: true,
        });
        const found = allLocal.find((item) => item.id === taskId);
        return found ? found : null;
      }
      if (sdkCtx?.client) {
        try {
          return await sdkCtx.client.tasks.get(taskId);
        } catch (err) {
          ignoreExpectedError(err, "not_found");
          return null;
        }
      }
      return null;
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
          showToast({
            message: result.message ? result.message : t("mobile.shell.widgetWorkspaceMismatch"),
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
    router,
    sdkCtx?.client,
    sessionExpired,
    showToast,
    t,
    taskMutations.complete,
    workspaceInfo.workspaceId,
  ]);
}
