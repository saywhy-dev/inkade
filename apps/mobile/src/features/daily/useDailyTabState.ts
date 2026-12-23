import {
  buildScheduleTaskForTodayPatch,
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
  useSyncEngineState,
  type WorkspaceDataAdapter,
} from "@inkade/client-runtime";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard } from "react-native";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileWriteAccess } from "../../lib/useMobileWriteAccess.ts";
import { useWorkspaceDocumentPool } from "../../lib/useWorkspaceDocumentPool.ts";
import {
  useMobileWorkspaceDataAdapter,
  useWorkspaceAdapterValue,
} from "../../providers/MobileSdkSyncProvider.tsx";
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

function readAdapterOpenTasks(adapter: WorkspaceDataAdapter): Promise<readonly TaskRecord[]> {
  return adapter.tasks.list({ includeCompleted: false });
}

function readAdapterWorkspaceDocs(adapter: WorkspaceDataAdapter) {
  return adapter.documents.list({ trashed: false });
}

interface UseDailyRolloverTasksOptions {
  readonly selectedDate: string;
  readonly todayIso: string;
  readonly isViewingToday: boolean;
  readonly localMode: boolean;
  readonly isQueryEnabled: boolean;
  readonly remoteEnabled: boolean;
  readonly adapter: WorkspaceDataAdapter | null;
  readonly hapticsEnabled: boolean;
  readonly showToast: ReturnType<typeof useAppStore.getState>["showToast"];
}

function useDailyRolloverTasks(opts: UseDailyRolloverTasksOptions) {
  const {
    selectedDate,
    todayIso,
    isViewingToday,
    localMode,
    isQueryEnabled,
    remoteEnabled,
    adapter,
    hapticsEnabled,
    showToast,
  } = opts;
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const openTasksQuery = useInfiniteMobileTasks(
    { includeCompleted: false },
    { enabled: remoteEnabled && isViewingToday },
  );
  const localOpenTasks = useWorkspaceAdapterValue(
    adapter,
    localMode && isQueryEnabled && isViewingToday,
    readAdapterOpenTasks,
    [],
    "daily-rollover-open-tasks",
  );
  const [schedulingTaskId, setSchedulingTaskId] = useState<TaskId | null>(null);
  const [completingTaskId, setCompletingTaskId] = useState<TaskId | null>(null);
  const taskWriteAccess = useMobileWriteAccess({ entityType: "task" });
  const canWrite = taskWriteAccess.canWrite;

  const items = useMemo<readonly ProjectedYesterdayRolloverItem<TaskRecord>[]>(() => {
    if (!isViewingToday) return EMPTY_ROLLOVER_TASKS;
    const candidates = localMode ? localOpenTasks.data : openTasksQuery.tasks;
    if (candidates.length === 0) return EMPTY_ROLLOVER_TASKS;
    return projectYesterdayRolloverTasks({
      activeDate: selectedDate,
      candidates,
    });
  }, [localMode, isViewingToday, localOpenTasks.data, openTasksQuery.tasks, selectedDate]);

  const handleScheduleTaskForToday = useCallback(
    async (task: TaskRecord): Promise<void> => {
      if (!canWrite || schedulingTaskId !== null || !adapter) return;
      const patch = buildScheduleTaskForTodayPatch(task, todayIso);
      setSchedulingTaskId(task.id);
      try {
        await adapter.tasks.update(task.id, { ...patch, expectedVersion: task.version });
        if (adapter.mode === "connected") {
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
      adapter,
      canWrite,
      hapticsEnabled,
      queryClient,
      schedulingTaskId,
      showToast,
      t,
      todayIso,
    ],
  );

  const handleCompleteRolloverTask = useCallback(
    async (task: TaskRecord): Promise<void> => {
      if (!canWrite || completingTaskId !== null || !adapter) return;
      setCompletingTaskId(task.id);
      try {
        await adapter.tasks.complete(task.id, true);
        if (adapter.mode === "connected") {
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
      adapter,
      canWrite,
      completingTaskId,
      hapticsEnabled,
      queryClient,
      showToast,
      t,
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

interface RolloverMutationResult {
  readonly rolled: Awaited<ReturnType<NonNullable<ReturnType<typeof useOptionalInkadeSdkContext>>["client"]["outlineNodes"]["rollover"]>>;
  readonly backlinkFailed: boolean;
}

function useDailyRolloverAndTemplateMutations(opts: {
  readonly selectedDate: string;
  readonly isDailyDocCurrent: boolean;
  readonly dailyDoc: { readonly id: DocumentId; readonly dailyDate: string | null } | undefined;
  readonly prevOutlineDoc: { readonly id: DocumentId; readonly dailyDate: string } | null;
  readonly defaultDailyTemplate: { readonly id: TemplateId } | null;
  readonly canWriteOutline: boolean;
  readonly hapticsEnabled: boolean;
  readonly showToast: ReturnType<typeof useAppStore.getState>["showToast"];
}) {
  const {
    selectedDate,
    isDailyDocCurrent,
    dailyDoc,
    prevOutlineDoc,
    defaultDailyTemplate,
    canWriteOutline,
    hapticsEnabled,
    showToast,
  } = opts;
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const [dismissedRolloverDocIds, setDismissedRolloverDocIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [dismissedTemplateDocIds, setDismissedTemplateDocIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const rolloverMutation = useMutation({
    mutationFn: async (vars: {
      readonly prevDocId: DocumentId;
      readonly prevDate: string;
      readonly dailyDocId: DocumentId;
    }): Promise<RolloverMutationResult> => {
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
      let backlinkFailed = false;
      if (backlinkOps.length > 0) {
        try {
          await sdkCtx.client.outlineNodes.batch({
            documentId: vars.dailyDocId,
            operations: backlinkOps,
          });
        } catch (err) {
          backlinkFailed = true;
          console.warn("[mobile-daily] rollover backlink batch failed", err);
        }
      }
      return { rolled, backlinkFailed };
    },
    onSuccess: ({ rolled, backlinkFailed }, vars) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(vars.prevDocId) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyPrefix() });
      if (backlinkFailed) {
        void triggerOutcomeHaptic(hapticsEnabled, "warning");
        showToast({
          message: t("mobile.daily.rolloverBacklinkPartialWarning", { count: rolled.length }),
          tone: "warning",
        });
        return;
      }
      setDismissedRolloverDocIds((prev) => new Set(prev).add(vars.dailyDocId));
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

  return {
    dismissedRolloverDocIds,
    dismissedTemplateDocIds,
    rolloverPending: rolloverMutation.isPending,
    applyTemplatePending: applyTemplateMutation.isPending,
    handleRollover,
    dismissRollover,
    handleApplyTemplate,
    dismissTemplateBanner,
  };
}

function resolveDailyDocView(params: {
  readonly localMode: boolean;
  readonly selectedDate: string;
  readonly localDailyData: DailyOutlineResponse | null;
  readonly localDailyPending: boolean;
  readonly remoteDailyData: DailyOutlineResponse | undefined;
  readonly remoteDailyLoading: boolean;
  readonly remoteIsPlaceholder: boolean;
}) {
  const rawDailyDoc = params.localMode
    ? params.localDailyData?.document
    : params.remoteDailyData?.document;
  const isDailyDocCurrent = params.localMode
    ? Boolean(rawDailyDoc && rawDailyDoc.dailyDate === params.selectedDate)
    : Boolean(
        !params.remoteIsPlaceholder &&
          rawDailyDoc &&
          rawDailyDoc.dailyDate === params.selectedDate,
      );
  const dailyDoc = isDailyDocCurrent ? rawDailyDoc : undefined;
  let dailyNodes = EMPTY_DAILY_NODES;
  if (isDailyDocCurrent) {
    dailyNodes = params.localMode
      ? (params.localDailyData?.nodes ?? EMPTY_DAILY_NODES)
      : (params.remoteDailyData?.nodes ?? EMPTY_DAILY_NODES);
  }
  const dailyLoading = params.localMode
    ? params.localDailyPending
    : params.remoteDailyLoading ||
      params.remoteIsPlaceholder ||
      Boolean(rawDailyDoc && rawDailyDoc.dailyDate !== params.selectedDate);
  return { isDailyDocCurrent, dailyDoc, dailyNodes, dailyLoading };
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
  const queryClient = useQueryClient();
  const adapter = useMobileWorkspaceDataAdapter();
  const sessionMode = useAppStore((s) => s.sessionMode);
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const localMode = adapter?.mode === "local_only" || sessionMode === "local_only";
  const remoteEnabled = !localMode && isConnected;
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
  const [quickAppendPending, setQuickAppendPending] = useState(false);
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

  const syncState = useSyncEngineState();
  const dailyQuery = useInkadeDailyOutline(selectedDate, { enabled: remoteEnabled });
  const workspaceDocsQuery = useInfiniteInkadeDocuments({}, { enabled: remoteEnabled });
  const templatesQuery = useInkadeTemplates("outline", { enabled: remoteEnabled });
  const isViewingToday = selectedDate === todayIso;
  const rolloverTasksState = useDailyRolloverTasks({
    selectedDate,
    todayIso,
    isViewingToday,
    localMode,
    isQueryEnabled,
    remoteEnabled,
    adapter,
    hapticsEnabled,
    showToast,
  });

  const localDailyReader = useCallback(
    (activeAdapter: WorkspaceDataAdapter) => activeAdapter.daily.get(selectedDate),
    [selectedDate],
  );
  const localDaily = useWorkspaceAdapterValue(
    adapter,
    localMode && isQueryEnabled,
    localDailyReader,
    null,
    selectedDate,
  );
  const localDocs = useWorkspaceAdapterValue(
    adapter,
    localMode && isQueryEnabled,
    readAdapterWorkspaceDocs,
    [],
    "daily-workspace-docs",
  );

  const { isDailyDocCurrent, dailyDoc, dailyNodes, dailyLoading } = resolveDailyDocView({
    localMode,
    selectedDate,
    localDailyData: localDaily.data,
    localDailyPending: localDaily.isPending,
    remoteDailyData: dailyQuery.data,
    remoteDailyLoading: dailyQuery.isLoading,
    remoteIsPlaceholder: Boolean(dailyQuery.isPlaceholderData),
  });
  const writeAccess = useMobileWriteAccess({
    spaceId: dailyDoc?.spaceId,
    entityType: "document",
  });
  const canQuickAppend = writeAccess.canAppend;
  const canWriteOutline = writeAccess.canWrite;

  useEffect(() => {
    if (!quickAppendEnabled || !canQuickAppend) {
      setQuickAppendOpen(false);
      return;
    }
    return subscribeDailyQuickAppendOpen(() => setQuickAppendOpen(true));
  }, [canQuickAppend, quickAppendEnabled]);

  const workspaceDocs = useWorkspaceDocumentPool(
    localMode ? localDocs.data : workspaceDocsQuery.documents,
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
  const defaultDailyTemplate = useMemo(
    () => (templatesQuery.data ?? []).find((tpl) => tpl.isDefaultDaily) ?? null,
    [templatesQuery.data],
  );
  const {
    dismissedRolloverDocIds,
    dismissedTemplateDocIds,
    rolloverPending,
    applyTemplatePending,
    handleRollover,
    dismissRollover,
    handleApplyTemplate,
    dismissTemplateBanner,
  } = useDailyRolloverAndTemplateMutations({
    selectedDate,
    isDailyDocCurrent,
    dailyDoc,
    prevOutlineDoc,
    defaultDailyTemplate,
    canWriteOutline,
    hapticsEnabled,
    showToast,
  });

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

  const showTemplateBanner = Boolean(
    canWriteOutline &&
      isDailyDocCurrent &&
      dailyDoc &&
      defaultDailyTemplate &&
      !dailyLoading &&
      dailyNodes.length === 0 &&
      !dismissedTemplateDocIds.has(dailyDoc.id),
  );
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
      await (localMode ? localDaily.refetch() : dailyQuery.refetch());
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setRefreshing(false);
    }
  }, [dailyQuery, localDaily, localMode, showToast, t]);

  const handleQuickAppend = useCallback(async (): Promise<void> => {
    const clean = draftText.trim();
    if (!clean || quickAppendPending || dailyLoading || !canQuickAppend || !adapter) return;
    setDraftText("");
    setQuickAppendPending(true);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    try {
      await adapter.daily.append(selectedDate, { contentMarkdown: clean, checked: null });
      if (adapter.mode === "connected") {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(selectedDate) });
      }
      setQuickAppendOpen(false);
      Keyboard.dismiss();
    } catch (error) {
      setDraftText(clean);
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setQuickAppendPending(false);
    }
  }, [
    adapter,
    canQuickAppend,
    dailyLoading,
    draftText,
    hapticsEnabled,
    queryClient,
    quickAppendPending,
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
    dailyAppendPending: quickAppendPending,
    workspaceDocs,
    formattedDateLabel,
    isViewingToday,
    stripDays,
    populatedDates,
    syncStatus,
    rolloverTodos,
    rolloverSourceDate: prevOutlineDoc?.dailyDate ?? null,
    rolloverPending,
    handleRollover,
    dismissRollover,
    rolloverTasksState,
    defaultDailyTemplate,
    showTemplateBanner,
    applyTemplatePending,
    handleApplyTemplate,
    dismissTemplateBanner,
    handleRefresh,
    handleQuickAppend,
  };
}
