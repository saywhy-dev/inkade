import {
  buildScheduleTaskForTodayPatch,
  ignoreExpectedError,
  isValidDailyDate,
  projectYesterdayRolloverTasks,
  type DocumentId,
  type OutlineNode,
  type ProjectedYesterdayRolloverItem,
  type TaskId,
  type TaskRecord,
  type TemplateId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type DailyOutlineResponse } from "@inkade/sdk";
import {
  useInfiniteInkadeDocuments,
  useInkadeDailyOutline,
  useInkadeOutlineNodes,
  useInkadeTemplates,
  useLocalFirstDailyAppend,
  useLocalFirstTaskMutations,
  useOptionalInkadeSdkContext,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard } from "react-native";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useWorkspaceDocumentPool } from "../../lib/useWorkspaceDocumentPool.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { appendLocalVaultDailyNote } from "../../capture/local-vault-capture.ts";
import {
  readLocalVaultDailyOutline,
  readLocalVaultDocuments,
  readLocalVaultTasks,
  useLocalVaultReplicaValue,
} from "../../shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useInfiniteMobileTasks } from "../tasks/useInfiniteMobileTasks.ts";
import { useTodayLocalIso } from "../tasks/useTodayLocalIso.ts";
import {
  appendDailyOriginBacklink,
  buildSevenDayStrip,
  collectPopulatedDailyDates,
  findPreviousDailyOutlineDoc,
  formatDailyHeaderDate,
  resolveMobileSyncDotStatus,
  selectRolloverTodoNodes,
} from "./daily-helpers.ts";
import { subscribeDailyQuickAppendOpen } from "./daily-quick-append-signal.ts";

const EMPTY_DAILY_NODES: readonly OutlineNode[] = [];
const EMPTY_ROLLOVER_TASKS: readonly ProjectedYesterdayRolloverItem<TaskRecord>[] = [];

interface UseDailyRolloverTasksOptions {
  readonly selectedDate: string;
  readonly todayIso: string;
  readonly isViewingToday: boolean;
  readonly isLocalOnly: boolean;
  readonly isQueryEnabled: boolean;
  readonly remoteEnabled: boolean;
  readonly localVaultSession: ReturnType<typeof useOptionalLocalVaultSession>;
  readonly hapticsEnabled: boolean;
  readonly showToast: ReturnType<typeof useAppStore.getState>["showToast"];
}

function useDailyRolloverTasks(opts: UseDailyRolloverTasksOptions) {
  const {
    selectedDate,
    todayIso,
    isViewingToday,
    isLocalOnly,
    isQueryEnabled,
    remoteEnabled,
    localVaultSession,
    hapticsEnabled,
    showToast,
  } = opts;
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const taskMutations = useLocalFirstTaskMutations();
  const openTasksQuery = useInfiniteMobileTasks(
    { includeCompleted: false },
    { enabled: remoteEnabled && isViewingToday },
  );
  const localTasksReader = useCallback(
    (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) =>
      readLocalVaultTasks(replica, { includeCompleted: false }),
    [],
  );
  const localOpenTasks = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled && isViewingToday,
    localTasksReader,
    [],
    "daily-rollover-open-tasks",
  );
  const [schedulingTaskId, setSchedulingTaskId] = useState<TaskId | null>(null);
  const [completingTaskId, setCompletingTaskId] = useState<TaskId | null>(null);
  const taskWriteAccess = useMobileWriteAccess({ entityType: "task" });
  const canWrite = isLocalOnly
    ? Boolean(localVaultSession?.principal.canWrite)
    : taskWriteAccess.canWrite;

  const items = useMemo<readonly ProjectedYesterdayRolloverItem<TaskRecord>[]>(() => {
    if (!isViewingToday) return EMPTY_ROLLOVER_TASKS;
    const candidates = isLocalOnly ? localOpenTasks.data : openTasksQuery.tasks;
    if (candidates.length === 0) return EMPTY_ROLLOVER_TASKS;
    return projectYesterdayRolloverTasks({
      activeDate: selectedDate,
      candidates,
    });
  }, [isLocalOnly, isViewingToday, localOpenTasks.data, openTasksQuery.tasks, selectedDate]);

  const handleScheduleTaskForToday = useCallback(
    async (task: TaskRecord): Promise<void> => {
      if (!canWrite || schedulingTaskId !== null) return;
      const patch = buildScheduleTaskForTodayPatch(task, todayIso);
      setSchedulingTaskId(task.id);
      try {
        if (isLocalOnly) {
          if (!localVaultSession) return;
          await localVaultSession.writer.upsertTask({
            id: task.id,
            spaceId: task.spaceId,
            title: task.title,
            statusId: task.statusId,
            projectId: task.projectId,
            dueDate: task.dueDate,
            scheduledDate: patch.scheduledDate,
            priority: task.priority,
            descriptionMarkdown: task.descriptionMarkdown,
          });
        } else {
          await taskMutations.update.mutateAsync({
            taskId: task.id,
            patch,
            baseVersion: task.version,
          });
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
        }
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("daily.yesterdayRolloverScheduledTodayToast"), tone: "success" });
      } catch (error) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: formatErrorMessage(error, t), tone: "error" });
      } finally {
        setSchedulingTaskId(null);
      }
    },
    [
      canWrite,
      hapticsEnabled,
      isLocalOnly,
      localVaultSession,
      queryClient,
      schedulingTaskId,
      showToast,
      t,
      taskMutations.update,
      todayIso,
    ],
  );

  const handleCompleteRolloverTask = useCallback(
    async (task: TaskRecord): Promise<void> => {
      if (!canWrite || completingTaskId !== null) return;
      setCompletingTaskId(task.id);
      try {
        if (isLocalOnly) {
          if (!localVaultSession) return;
          await localVaultSession.writer.toggleTaskCompleted(task.id, true);
        } else {
          await taskMutations.complete.mutateAsync({
            taskId: task.id,
            completed: true,
            baseVersion: task.version,
          });
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
        }
        void triggerOutcomeHaptic(hapticsEnabled, "success");
      } catch (error) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: formatErrorMessage(error, t), tone: "error" });
      } finally {
        setCompletingTaskId(null);
      }
    },
    [
      canWrite,
      completingTaskId,
      hapticsEnabled,
      isLocalOnly,
      localVaultSession,
      queryClient,
      showToast,
      t,
      taskMutations.complete,
    ],
  );

  return {
    items,
    canWrite,
    schedulingTaskId,
    completingTaskId,
    onScheduleToday: (task: TaskRecord) => {
      void handleScheduleTaskForToday(task);
    },
    onCompleteTask: (task: TaskRecord) => {
      void handleCompleteRolloverTask(task);
    },
  };
}

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export interface DailyTabStateOptions {
  /**
   * Backgrounded tab screens pass `false` so a tab-level FAB signal can never open the dock while
   * another screen owns the keyboard and first responder.
   */
  readonly quickAppendEnabled?: boolean | undefined;
}

export function useDailyTabState(
  rawDateParam: string | string[] | undefined,
  options: DailyTabStateOptions = {},
) {
  const quickAppendEnabled = options.quickAppendEnabled ?? true;
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const remoteEnabled = !isLocalOnly && isConnected;
  const localVaultSession = useOptionalLocalVaultSession();
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const paramDate = firstParam(rawDateParam)?.trim();
  const validParamDate = paramDate && isValidDailyDate(paramDate) ? paramDate : undefined;

  const todayIso = useTodayLocalIso();
  const [selectedDate, setSelectedDate] = useState<string>(() => validParamDate ?? todayIso);
  const [pickerVisible, setPickerVisible] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [quickAppendOpen, setQuickAppendOpen] = useState(false);
  const prevSelectedDateRef = useRef(selectedDate);

  useEffect(() => {
    if (validParamDate) setSelectedDate(validParamDate);
  }, [validParamDate]);

  useEffect(() => {
    if (prevSelectedDateRef.current === selectedDate) return;
    prevSelectedDateRef.current = selectedDate;
    setDraftText("");
    setQuickAppendOpen(false);
  }, [selectedDate]);

  const closeQuickAppend = useCallback(() => {
    setQuickAppendOpen(false);
  }, []);

  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const syncState = useSyncEngineState();
  const dailyQuery = useInkadeDailyOutline(selectedDate, { enabled: remoteEnabled });
  const workspaceDocsQuery = useInfiniteInkadeDocuments({}, { enabled: remoteEnabled });
  const templatesQuery = useInkadeTemplates("outline", { enabled: remoteEnabled });
  const dailyAppend = useLocalFirstDailyAppend();
  const isViewingToday = selectedDate === todayIso;
  const rolloverTasksState = useDailyRolloverTasks({
    selectedDate,
    todayIso,
    isViewingToday,
    isLocalOnly,
    isQueryEnabled,
    remoteEnabled,
    localVaultSession,
    hapticsEnabled,
    showToast,
  });

  const localDailyReader = useCallback(
    (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) =>
      readLocalVaultDailyOutline(replica, selectedDate),
    [selectedDate],
  );
  const localDocsReader = useCallback(
    (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) =>
      readLocalVaultDocuments(replica, { trashedOnly: false }),
    [],
  );
  const localDaily = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localDailyReader,
    null,
    selectedDate,
  );
  const localDocs = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localDocsReader,
    [],
    "daily-workspace-docs",
  );

  const rawDailyDoc = isLocalOnly ? localDaily.data?.document : dailyQuery.data?.document;
  const isDailyDocCurrent = isLocalOnly
    ? Boolean(rawDailyDoc && rawDailyDoc.dailyDate === selectedDate)
    : Boolean(
        !dailyQuery.isPlaceholderData &&
          rawDailyDoc &&
          rawDailyDoc.dailyDate === selectedDate,
      );
  const dailyDoc = isDailyDocCurrent ? rawDailyDoc : undefined;
  let dailyNodes = EMPTY_DAILY_NODES;
  if (isDailyDocCurrent) {
    dailyNodes = isLocalOnly
      ? (localDaily.data?.nodes ?? EMPTY_DAILY_NODES)
      : (dailyQuery.data?.nodes ?? EMPTY_DAILY_NODES);
  }
  const dailyLoading = isLocalOnly
    ? localDaily.isPending
    : dailyQuery.isLoading ||
      Boolean(dailyQuery.isPlaceholderData) ||
      Boolean(rawDailyDoc && rawDailyDoc.dailyDate !== selectedDate);
  const writeAccess = useMobileWriteAccess({
    spaceId: dailyDoc?.spaceId,
    entityType: "document",
  });
  const canQuickAppend = isLocalOnly
    ? Boolean(localVaultSession?.principal.canWrite)
    : writeAccess.canAppend;
  const canWriteOutline = isLocalOnly
    ? Boolean(localVaultSession?.principal.canWrite)
    : writeAccess.canWrite;

  useEffect(() => {
    if (!quickAppendEnabled || !canQuickAppend) {
      setQuickAppendOpen(false);
      return;
    }
    return subscribeDailyQuickAppendOpen(() => setQuickAppendOpen(true));
  }, [canQuickAppend, quickAppendEnabled]);

  const workspaceDocs = useWorkspaceDocumentPool(
    isLocalOnly ? localDocs.data : workspaceDocsQuery.documents,
  );

  const formattedDateLabel = useMemo(
    () => formatDailyHeaderDate(selectedDate, locale),
    [locale, selectedDate],
  );
  const prevOutlineDoc = useMemo(
    () => (isViewingToday ? findPreviousDailyOutlineDoc(workspaceDocs, selectedDate) : null),
    [isViewingToday, selectedDate, workspaceDocs],
  );
  const prevNodesQuery = useInkadeOutlineNodes(prevOutlineDoc?.id, {
    enabled: remoteEnabled && isViewingToday && Boolean(prevOutlineDoc?.id),
  });
  const [dismissedRolloverDocIds, setDismissedRolloverDocIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [dismissedTemplateDocIds, setDismissedTemplateDocIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const rolloverTodos = useMemo(() => {
    if (!canWriteOutline || !isViewingToday || !isDailyDocCurrent || !dailyDoc || !prevOutlineDoc) {
      return EMPTY_DAILY_NODES;
    }
    if (dismissedRolloverDocIds.has(dailyDoc.id)) return EMPTY_DAILY_NODES;
    return selectRolloverTodoNodes(prevNodesQuery.data ?? EMPTY_DAILY_NODES);
  }, [
    canWriteOutline,
    dailyDoc,
    dismissedRolloverDocIds,
    isDailyDocCurrent,
    isViewingToday,
    prevNodesQuery.data,
    prevOutlineDoc,
  ]);

  const defaultDailyTemplate = useMemo(
    () => (templatesQuery.data ?? []).find((tpl) => tpl.isDefaultDaily) ?? null,
    [templatesQuery.data],
  );
  const showTemplateBanner = Boolean(
    canWriteOutline &&
      isDailyDocCurrent &&
      dailyDoc &&
      defaultDailyTemplate &&
      !dailyLoading &&
      dailyNodes.length === 0 &&
      !dismissedTemplateDocIds.has(dailyDoc.id),
  );

  const rolloverMutation = useMutation({
    mutationFn: async (vars: {
      readonly prevDocId: DocumentId;
      readonly prevDate: string;
      readonly dailyDocId: DocumentId;
    }) => {
      if (!sdkCtx?.client) {
        throw new Error("Inkade client is not connected");
      }
      const rolled = await sdkCtx.client.outlineNodes.rollover(vars.prevDocId, vars.dailyDocId);
      const rolledIds = new Set(rolled.map((node) => node.id));
      const backlinkOps = rolled
        .filter((node) => node.parentNodeId === null || !rolledIds.has(node.parentNodeId))
        .flatMap((node) => {
          const nextMarkdown = appendDailyOriginBacklink(node.contentMarkdown, vars.prevDate);
          if (nextMarkdown === node.contentMarkdown) return [];
          return [{ op: "update" as const, nodeId: node.id, contentMarkdown: nextMarkdown }];
        });
      if (backlinkOps.length > 0) {
        try {
          await sdkCtx.client.outlineNodes.batch({
            documentId: vars.dailyDocId,
            operations: backlinkOps,
          });
        } catch (err) {
          ignoreExpectedError(err, "optimistic_secondary");
        }
      }
      return rolled;
    },
    onSuccess: (rolled, vars) => {
      setDismissedRolloverDocIds((prev) => new Set(prev).add(vars.dailyDocId));
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(vars.prevDocId) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyPrefix() });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({
        message: t("mobile.daily.rolloverSuccess", { count: rolled.length }),
        tone: "success",
      });
    },
    onError: (error) => {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    },
  });

  const applyTemplateMutation = useMutation({
    mutationFn: async (vars: {
      readonly templateId: TemplateId;
      readonly dailyDocId: DocumentId;
      readonly date: string;
    }) => {
      if (!sdkCtx?.client) {
        throw new Error("Inkade client is not connected");
      }
      return sdkCtx.client.templates.apply(vars.templateId, { dailyDate: vars.date });
    },
    onSuccess: (res, vars) => {
      setDismissedTemplateDocIds((prev) => new Set(prev).add(vars.dailyDocId));
      const queryKey = inkadeQueryKeys.dailyOutline(vars.date);
      if (res.nodes) {
        queryClient.setQueryData<DailyOutlineResponse>(queryKey, (prev) =>
          prev ? { ...prev, nodes: res.nodes ?? prev.nodes } : prev,
        );
      } else {
        void queryClient.invalidateQueries({ queryKey });
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("daily.templateApplied"), tone: "success" });
    },
    onError: (error) => {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    },
  });

  const handleRollover = useCallback((): void => {
    if (
      !canWriteOutline ||
      !isDailyDocCurrent ||
      !prevOutlineDoc ||
      !dailyDoc ||
      dailyDoc.dailyDate !== selectedDate ||
      rolloverMutation.isPending
    ) {
      return;
    }
    rolloverMutation.mutate({
      prevDocId: prevOutlineDoc.id,
      prevDate: prevOutlineDoc.dailyDate,
      dailyDocId: dailyDoc.id,
    });
  }, [
    canWriteOutline,
    dailyDoc,
    isDailyDocCurrent,
    prevOutlineDoc,
    rolloverMutation,
    selectedDate,
  ]);

  const dismissRollover = useCallback((): void => {
    if (!isDailyDocCurrent || !dailyDoc) return;
    setDismissedRolloverDocIds((prev) => new Set(prev).add(dailyDoc.id));
  }, [dailyDoc, isDailyDocCurrent]);

  const handleApplyTemplate = useCallback((): void => {
    if (
      !canWriteOutline ||
      !isDailyDocCurrent ||
      !defaultDailyTemplate ||
      !dailyDoc ||
      dailyDoc.dailyDate !== selectedDate ||
      applyTemplateMutation.isPending
    ) {
      return;
    }
    applyTemplateMutation.mutate({
      templateId: defaultDailyTemplate.id,
      dailyDocId: dailyDoc.id,
      date: selectedDate,
    });
  }, [
    applyTemplateMutation,
    canWriteOutline,
    dailyDoc,
    defaultDailyTemplate,
    isDailyDocCurrent,
    selectedDate,
  ]);

  const dismissTemplateBanner = useCallback((): void => {
    if (!isDailyDocCurrent || !dailyDoc) return;
    setDismissedTemplateDocIds((prev) => new Set(prev).add(dailyDoc.id));
  }, [dailyDoc, isDailyDocCurrent]);
  const stripDays = useMemo(
    () => buildSevenDayStrip(selectedDate, todayIso),
    [selectedDate, todayIso],
  );
  const populatedDates = useMemo(() => {
    const dates = collectPopulatedDailyDates(workspaceDocs);
    if (isDailyDocCurrent && dailyNodes.length > 0) dates.add(selectedDate);
    return dates;
  }, [dailyNodes.length, isDailyDocCurrent, selectedDate, workspaceDocs]);

  const syncStatus = resolveMobileSyncDotStatus({
    isOnline,
    syncPhase: syncState?.phase,
    conflictCount: syncState?.conflictCount ?? 0,
    isSyncingQueue,
  });

  const handleRefresh = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    try {
      await (isLocalOnly ? localDaily.refetch() : dailyQuery.refetch());
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setRefreshing(false);
    }
  }, [dailyQuery, isLocalOnly, localDaily, showToast, t]);

  const handleQuickAppend = useCallback(async (): Promise<void> => {
    const clean = draftText.trim();
    if (!clean || dailyAppend.isPending || dailyLoading || !canQuickAppend) return;
    setDraftText("");
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    try {
      if (isLocalOnly) {
        if (!localVaultSession) return;
        await appendLocalVaultDailyNote({
          session: localVaultSession,
          date: selectedDate,
          contentMarkdown: clean,
          defaultSpaceName: t("mobile.localVault.defaultSpaceName"),
        });
      } else {
        await dailyAppend.mutateAsync({
          date: selectedDate,
          ...(isDailyDocCurrent && dailyDoc?.id ? { documentId: dailyDoc.id } : {}),
          input: { contentMarkdown: clean, checked: null },
        });
      }
      setQuickAppendOpen(false);
      Keyboard.dismiss();
    } catch (error) {
      setDraftText(clean);
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  }, [
    canQuickAppend,
    dailyAppend,
    dailyDoc?.id,
    dailyLoading,
    draftText,
    hapticsEnabled,
    isDailyDocCurrent,
    isLocalOnly,
    localVaultSession,
    selectedDate,
    showToast,
    t,
  ]);

  return {
    locale,
    todayIso,
    selectedDate,
    setSelectedDate,
    pickerVisible,
    setPickerVisible,
    draftText,
    setDraftText,
    quickAppendOpen,
    closeQuickAppend,
    refreshing,
    hapticsEnabled,
    canQuickAppend,
    canWriteOutline,
    isDailyDocCurrent,
    dailyDoc,
    dailyNodes,
    dailyLoading,
    dailyAppendPending: dailyAppend.isPending,
    workspaceDocs,
    formattedDateLabel,
    isViewingToday,
    stripDays,
    populatedDates,
    syncStatus,
    rolloverTodos,
    rolloverSourceDate: prevOutlineDoc?.dailyDate ?? null,
    rolloverPending: rolloverMutation.isPending,
    handleRollover,
    dismissRollover,
    rolloverTasksState,
    defaultDailyTemplate,
    showTemplateBanner,
    applyTemplatePending: applyTemplateMutation.isPending,
    handleApplyTemplate,
    dismissTemplateBanner,
    handleRefresh,
    handleQuickAppend,
  };
}
