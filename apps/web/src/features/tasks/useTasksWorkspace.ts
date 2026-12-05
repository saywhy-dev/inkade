import {
  classifyTaskBucket,
  extractInlineTags,
  isTaskSavedView,
  type OutlineNode,
  type OutlineNodeId,
  type SavedView,
  type SavedViewId,
  type SavedViewTaskFilter,
  type SpaceId,
  type TaskBucket,
  type TaskPriority,
  type TasksStatusFilter,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type ListTasksParams } from "@inkade/sdk";
import {
  useDeleteSavedViewMutation,
  useInkadeClient,
  useInkadeDocuments,
  useInkadeSavedViews,
  useInkadeSpaces,
} from "@inkade/sdk/react";
import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import { showErrorToast, showSuccessToast } from "../../lib/undo.ts";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { resolveItemScheduledDate } from "./TaskItemCard.tsx";
import {
  dispatchOrOpenThreadDialog,
  useReadOnlyMode,
} from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";
import { hasActiveOverlayInDom, isEditableEventTarget, isImeEvent } from "../../lib/shortcuts.ts";
import type { TasksBoardGroupMode } from "./TasksBoardView.tsx";
import type {
  QuickAddPreset,
  TaskGroupFilter,
  TaskKpiGroup,
  TasksBucketedGroups,
  TaskSourceEngineFilter,
  TaskStatusFilter,
  TasksStats,
  TasksViewProps,
  TasksWorkspaceMode,
} from "./types.ts";
import { useTasksMutations } from "./useTasksMutations.ts";

export interface UseTasksWorkspaceOptions extends TasksViewProps {
  readonly scrollToNodeIdRef: React.MutableRefObject<((nodeId: OutlineNodeId) => void) | null>;
}

export function useTasksWorkspace({
  readonly: readonlyProp,
  initialViewMode,
  urlState,
  onUrlStateChange,
  scrollToNodeIdRef,
}: UseTasksWorkspaceOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const { preferences, updatePreferences } = useUserPreferences();
  const canvasWidth = preferences.layout.workspaceCanvasWidth;
  const todayStr = getTodayDailyDate();
  const tomorrowStr = computeDeferTargetDate(todayStr, "tomorrow");

  const viewMode: TasksWorkspaceMode =
    urlState?.view ?? initialViewMode ?? preferences.tasks.viewMode;
  const boardGroupBy: TasksBoardGroupMode =
    urlState?.boardGroup ?? preferences.tasks.boardGroupBy;
  const groupFilter: TaskGroupFilter = urlState?.group ?? preferences.tasks.groupFilter;
  const prefStatusFilter: TasksStatusFilter =
    urlState?.status ?? preferences.tasks.statusFilter;
  const statusFilter: TaskStatusFilter =
    prefStatusFilter === "done" ? "completed" : prefStatusFilter;
  const quickAddPreset: QuickAddPreset = preferences.tasks.quickAddPreset;
  const showCompletedInAll = preferences.tasks.showCompletedInAll;
  const showCardDetails = preferences.tasks.showCardDetails;

  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [quickAddExpanded, setQuickAddExpanded] = useState(false);
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
  const [activeSavedViewId, setActiveSavedViewId] = useState<SavedViewId | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<OutlineNodeId | null>(null);
  const [detailNodeId, setDetailNodeId] = useState<OutlineNodeId | null>(null);
  const [selectedBatchIds, setSelectedBatchIds] = useState<ReadonlySet<OutlineNodeId>>(
    () => new Set(),
  );

  const isUrlControlled = Boolean(onUrlStateChange);
  const [localPriorityFilter, setLocalPriorityFilter] = useState<string>(
    () => urlState?.priority ?? "__all__",
  );
  const [localSourceEngineFilter, setLocalSourceEngineFilter] =
    useState<TaskSourceEngineFilter>(() => urlState?.engine ?? "all");
  const [localSpaceFilter, setLocalSpaceFilter] = useState<SpaceId | "__all__">(
    () => urlState?.space ?? "__all__",
  );
  const [localTagFilter, setLocalTagFilter] = useState<string>(() => urlState?.tag ?? "");
  const [localSearchQuery, setLocalSearchQuery] = useState<string>(() => urlState?.q ?? "");

  const priorityFilter = isUrlControlled
    ? (urlState?.priority ?? "__all__")
    : localPriorityFilter;
  const sourceEngineFilter = isUrlControlled
    ? (urlState?.engine ?? "all")
    : localSourceEngineFilter;
  const spaceFilter = isUrlControlled ? (urlState?.space ?? "__all__") : localSpaceFilter;
  const tagFilter = isUrlControlled ? (urlState?.tag ?? "") : localTagFilter;
  const searchQuery = isUrlControlled ? (urlState?.q ?? "") : localSearchQuery;

  const setViewMode = useCallback(
    (next: TasksWorkspaceMode) => {
      updatePreferences({ tasks: { viewMode: next } });
      onUrlStateChange?.({ view: next });
    },
    [onUrlStateChange, updatePreferences],
  );

  const setBoardGroupBy = useCallback(
    (next: TasksBoardGroupMode) => {
      updatePreferences({ tasks: { boardGroupBy: next } });
      onUrlStateChange?.({ boardGroup: next });
    },
    [onUrlStateChange, updatePreferences],
  );

  const setGroupFilter = useCallback(
    (next: TaskGroupFilter) => {
      onUrlStateChange?.({ group: next });
    },
    [onUrlStateChange],
  );

  const setStatusFilter = useCallback(
    (next: TaskStatusFilter) => {
      const normalized: TasksStatusFilter = next === "completed" ? "done" : next;
      onUrlStateChange?.({ status: normalized });
    },
    [onUrlStateChange],
  );

  const setQuickAddPreset = useCallback(
    (next: QuickAddPreset) => {
      updatePreferences({ tasks: { quickAddPreset: next } });
    },
    [updatePreferences],
  );

  const setShowCompletedInAll = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const next =
        typeof updater === "function" ? updater(preferences.tasks.showCompletedInAll) : updater;
      updatePreferences({ tasks: { showCompletedInAll: next } });
    },
    [preferences.tasks.showCompletedInAll, updatePreferences],
  );

  const setShowCardDetails = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const next =
        typeof updater === "function" ? updater(preferences.tasks.showCardDetails) : updater;
      updatePreferences({ tasks: { showCardDetails: next } });
    },
    [preferences.tasks.showCardDetails, updatePreferences],
  );

  const setPriorityFilter = useCallback(
    (next: string) => {
      setLocalPriorityFilter(next);
      onUrlStateChange?.({
        priority: next === "__all__" ? undefined : (next as TaskPriority),
      });
    },
    [onUrlStateChange],
  );

  const setSourceEngineFilter = useCallback(
    (next: TaskSourceEngineFilter) => {
      setLocalSourceEngineFilter(next);
      onUrlStateChange?.({
        engine: next === "all" ? undefined : next,
      });
    },
    [onUrlStateChange],
  );

  const setSpaceFilter = useCallback(
    (next: SpaceId | "__all__") => {
      setLocalSpaceFilter(next);
      onUrlStateChange?.({ space: next === "__all__" ? undefined : next });
    },
    [onUrlStateChange],
  );

  const setTagFilter = useCallback(
    (updater: string | ((prev: string) => string)) => {
      const next = typeof updater === "function" ? updater(tagFilter) : updater;
      setLocalTagFilter(next);
      onUrlStateChange?.({ tag: next || undefined });
    },
    [onUrlStateChange, tagFilter],
  );

  const setSearchQuery = useCallback(
    (next: string) => {
      setLocalSearchQuery(next);
      onUrlStateChange?.({ q: next.length > 0 ? next : undefined });
    },
    [onUrlStateChange],
  );

  const quickAddInputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Map<OutlineNodeId, HTMLDivElement>>(new Map());
  const lastBatchAnchorRef = useRef<OutlineNodeId | null>(null);

  const clearBatchSelection = useCallback(() => {
    setSelectedBatchIds(new Set());
  }, []);

  const handleCreatedNode = useCallback(
    (createdNode: OutlineNode): void => {
      setSelectedNodeId(createdNode.id);
      if (statusFilter === "completed") {
        setStatusFilter("open");
      }
      const scheduledDate = createdNode.scheduledDate ?? null;
      const bucket = classifyTaskBucket(
        {
          checked: createdNode.checked,
          scheduledDate,
          dueDate: createdNode.dueDate ?? null,
        },
        todayStr,
      );
      if (
        (groupFilter === "today" && scheduledDate !== todayStr) ||
        (groupFilter === "overdue" && bucket !== "overdue") ||
        (groupFilter === "anytime" && scheduledDate !== null)
      ) {
        setGroupFilter("all");
      }
    },
    [groupFilter, setGroupFilter, setStatusFilter, statusFilter, todayStr],
  );

  const spacesQuery = useInkadeSpaces();
  const savedViewsQuery = useInkadeSavedViews();
  const taskSavedViews = useMemo(
    () => (savedViewsQuery.data ?? []).filter(isTaskSavedView),
    [savedViewsQuery.data],
  );
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const spaceById = useMemo(
    () => new Map(spaces.map((s) => [s.id, s])),
    [spaces],
  );
  const docsQuery = useInkadeDocuments({ limit: 150 });
  const workspaceDocs = useMemo(
    () => (docsQuery.data ?? []).filter((d) => d.trashedAt === null),
    [docsQuery.data],
  );

  const mutations = useTasksMutations({
    t,
    isReadOnly,
    todayStr,
    tomorrowStr,
    quickAddPreset,
    spaceFilter,
    spaces,
    navigation,
    onCreatedNode: handleCreatedNode,
    onClearBatchSelection: clearBatchSelection,
  });

  const TASKS_PAGE_SIZE = 200;
  const taskFilter = useMemo<ListTasksParams>(
    () => ({
      status: "all",
      ...(spaceFilter !== "__all__" ? { spaceId: spaceFilter } : {}),
      ...(tagFilter ? { tag: tagFilter } : {}),
    }),
    [spaceFilter, tagFilter],
  );
  const tasksQuery = useInfiniteQuery({
    queryKey: [...inkadeQueryKeys.tasks(taskFilter), "infinite"] as const,
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) =>
      client.tasks.listPage({
        ...taskFilter,
        limit: TASKS_PAGE_SIZE,
        offset: pageParam,
      }),
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage.hasMore) return undefined;
      return allPages.reduce((sum, page) => sum + page.tasks.length, 0);
    },
  });

  const legacySeededTasks = queryClient.getQueryData<readonly WorkspaceTaskItem[]>(
    inkadeQueryKeys.tasks({ status: "all", limit: 500 }),
  );
  const usingLegacySeededTasks =
    !tasksQuery.data && spaceFilter === "__all__" && !tagFilter && Boolean(legacySeededTasks);

  const allTasks = useMemo(() => {
    if (usingLegacySeededTasks && legacySeededTasks) {
      return legacySeededTasks;
    }
    const pages = tasksQuery.data?.pages ?? [];
    const deduped = new Map<string, WorkspaceTaskItem>();
    for (const page of pages) {
      for (const item of page.tasks) {
        const key = item.taskId ?? item.node.id;
        if (!deduped.has(key)) {
          deduped.set(key, item);
        }
      }
    }
    return [...deduped.values()];
  }, [legacySeededTasks, tasksQuery.data, usingLegacySeededTasks]);
  const isTasksPending = tasksQuery.isPending && !usingLegacySeededTasks;
  const totalTasksCount = useMemo(() => {
    const pages = tasksQuery.data?.pages;
    if (!pages || pages.length === 0) return allTasks.length;
    return pages[pages.length - 1]?.total ?? allTasks.length;
  }, [allTasks.length, tasksQuery.data]);
  const hasMoreTasks = Boolean(tasksQuery.hasNextPage);

  const isOverdueTask = useCallback(
    (item: WorkspaceTaskItem): boolean =>
      item.node.checked === false &&
      !item.node.rolledOverToDocId &&
      classifyTaskBucket(
        {
          checked: item.node.checked,
          scheduledDate: resolveItemScheduledDate(item),
          dueDate: item.node.dueDate ?? null,
        },
        todayStr,
      ) === "overdue",
    [todayStr],
  );

  const isTodayTask = useCallback(
    (item: WorkspaceTaskItem): boolean => resolveItemScheduledDate(item) === todayStr,
    [todayStr],
  );

  const isAnytimeTask = useCallback(
    (item: WorkspaceTaskItem): boolean =>
      item.node.checked === false && resolveItemScheduledDate(item) === null,
    [],
  );

  const stats: TasksStats = useMemo(() => {
    let open = 0;
    let completed = 0;
    let today = 0;
    let overdue = 0;
    let anytime = 0;
    let ade = 0;
    for (const item of allTasks) {
      if (item.node.checked === false) open += 1;
      if (item.node.checked === true) completed += 1;
      if (isTodayTask(item) && item.node.checked === false) today += 1;
      if (isOverdueTask(item)) overdue += 1;
      if (isAnytimeTask(item)) anytime += 1;
      if (item.bindings.length > 0) ade += 1;
    }
    const total = allTasks.length;
    const completionPercent = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { open, completed, total, completionPercent, today, overdue, anytime, ade };
  }, [allTasks, isAnytimeTask, isOverdueTask, isTodayTask]);

  const availableTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of allTasks) {
      const tags = new Set([
        ...item.document.tags,
        ...extractInlineTags(item.node.contentMarkdown),
      ]);
      for (const tag of tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 14);
  }, [allTasks]);

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allTasks.filter((item) => {
      if (
        statusFilter === "open" &&
        item.node.checked !== false &&
        !mutations.recentlyCompletedIds.has(item.node.id)
      ) {
        return false;
      }
      if (statusFilter === "completed" && item.node.checked !== true) return false;

      if (groupFilter === "today" && !isTodayTask(item)) return false;
      if (groupFilter === "overdue" && !isOverdueTask(item)) return false;
      if (groupFilter === "anytime" && !isAnytimeTask(item)) return false;
      if (groupFilter === "ade" && item.bindings.length === 0) return false;

      if (priorityFilter !== "__all__") {
        const effectivePriority = item.node.priority ?? "none";
        if (effectivePriority !== priorityFilter) return false;
      }

      if (sourceEngineFilter !== "all") {
        const itemEngine =
          item.sourceEngine ??
          (item.document.kind === "article" || item.document.kind === "clip"
            ? "markdown"
            : "outline");
        if (itemEngine !== sourceEngineFilter) return false;
      }

      if (q) {
        const inlineTags = extractInlineTags(item.node.contentMarkdown).join(" ");
        const hay =
          `${item.node.contentText} ${item.node.contentMarkdown} ${item.document.title} ${item.document.tags.join(" ")} ${inlineTags}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    allTasks,
    groupFilter,
    isAnytimeTask,
    isOverdueTask,
    isTodayTask,
    mutations.recentlyCompletedIds,
    priorityFilter,
    searchQuery,
    sourceEngineFilter,
    statusFilter,
  ]);

  const bucketedGroups: TasksBucketedGroups = useMemo(() => {
    const buckets: Record<TaskBucket, WorkspaceTaskItem[]> = {
      overdue: [],
      today: [],
      tomorrow: [],
      week: [],
      upcoming: [],
      anytime: [],
      completed: [],
    };
    for (const item of filteredTasks) {
      if (mutations.recentlyCompletedIds.has(item.node.id) && statusFilter === "open") {
        const originalBucket = classifyTaskBucket(
          {
            checked: false,
            scheduledDate: resolveItemScheduledDate(item),
            dueDate: item.node.dueDate ?? null,
          },
          todayStr,
        );
        buckets[originalBucket].push(item);
        continue;
      }
      const bucket = classifyTaskBucket(
        {
          checked: item.node.checked,
          scheduledDate: resolveItemScheduledDate(item),
          dueDate: item.node.dueDate ?? null,
        },
        todayStr,
      );
      buckets[bucket].push(item);
    }
    return buckets;
  }, [filteredTasks, mutations.recentlyCompletedIds, statusFilter, todayStr]);

  // Visible ordered items for Shift-click range selection and J/K keyboard nav
  const visibleOrderedTasks = useMemo(() => {
    if (viewMode !== "list" || groupFilter !== "all" || statusFilter === "completed") {
      return filteredTasks;
    }
    const order: WorkspaceTaskItem[] = [
      ...bucketedGroups.overdue,
      ...bucketedGroups.today,
      ...bucketedGroups.tomorrow,
      ...bucketedGroups.week,
      ...bucketedGroups.upcoming,
      ...bucketedGroups.anytime,
    ];
    if (statusFilter === "all" && showCompletedInAll) {
      order.push(...bucketedGroups.completed);
    }
    return order;
  }, [
    bucketedGroups,
    filteredTasks,
    groupFilter,
    showCompletedInAll,
    statusFilter,
    viewMode,
  ]);

  useEffect(() => {
    if (
      selectedNodeId &&
      !visibleOrderedTasks.some((item) => item.node.id === selectedNodeId)
    ) {
      setSelectedNodeId(null);
    }
  }, [selectedNodeId, visibleOrderedTasks]);

  const handleJumpToContext = useCallback(
    (item: WorkspaceTaskItem): void => {
      if (item.document.dailyDate) {
        navigation.openDaily(item.document.dailyDate, { nodeId: item.node.id });
      } else {
        navigation.openDocument(item.document.id);
      }
    },
    [navigation],
  );

  const handleToggleBatchSelect = useCallback(
    (nodeId: OutlineNodeId, shiftKey: boolean): void => {
      if (isReadOnly) return;
      setSelectedBatchIds((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastBatchAnchorRef.current) {
          const anchorIdx = visibleOrderedTasks.findIndex(
            (item) => item.node.id === lastBatchAnchorRef.current,
          );
          const currentIdx = visibleOrderedTasks.findIndex(
            (item) => item.node.id === nodeId,
          );
          if (anchorIdx >= 0 && currentIdx >= 0) {
            const start = Math.min(anchorIdx, currentIdx);
            const end = Math.max(anchorIdx, currentIdx);
            for (let i = start; i <= end; i += 1) {
              const target = visibleOrderedTasks[i];
              if (target) next.add(target.node.id);
            }
            return next;
          }
        }
        if (next.has(nodeId)) {
          next.delete(nodeId);
        } else {
          next.add(nodeId);
        }
        return next;
      });
      lastBatchAnchorRef.current = nodeId;
    },
    [isReadOnly, visibleOrderedTasks],
  );

  const { setWhenOpenNodeId, toggleTodoMutation, whenOpenNodeId } = mutations;

  useEventListener("keydown", (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        hasActiveOverlayInDom() ||
        isImeEvent(event) ||
        isEditableEventTarget(event.target) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        dispatchTarget !== null
      ) {
        return;
      }

      if (event.key === "Escape" && selectedBatchIds.size > 0) {
        event.preventDefault();
        setSelectedBatchIds(new Set());
        return;
      }

      const lower = event.key.toLowerCase();
      if (lower === "n") {
        event.preventDefault();
        setQuickAddExpanded(true);
        window.setTimeout(() => {
          quickAddInputRef.current?.focus();
        }, 0);
        return;
      }

      if (visibleOrderedTasks.length === 0) return;

      const currentIndex = selectedNodeId
        ? visibleOrderedTasks.findIndex((item) => item.node.id === selectedNodeId)
        : 0;
      const activeItem =
        visibleOrderedTasks[Math.max(0, currentIndex)] ?? visibleOrderedTasks[0];

      if (lower === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        const nextIdx = Math.min(
          visibleOrderedTasks.length - 1,
          currentIndex < 0 ? 0 : currentIndex + 1,
        );
        const nextItem = visibleOrderedTasks[nextIdx];
        if (nextItem) {
          setSelectedNodeId(nextItem.node.id);
          if (scrollToNodeIdRef.current) {
            scrollToNodeIdRef.current(nextItem.node.id);
          } else {
            rowRefs.current.get(nextItem.node.id)?.scrollIntoView({ block: "nearest" });
          }
        }
        return;
      }

      if (lower === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        const nextIdx = Math.max(0, currentIndex < 0 ? 0 : currentIndex - 1);
        const nextItem = visibleOrderedTasks[nextIdx];
        if (nextItem) {
          setSelectedNodeId(nextItem.node.id);
          if (scrollToNodeIdRef.current) {
            scrollToNodeIdRef.current(nextItem.node.id);
          } else {
            rowRefs.current.get(nextItem.node.id)?.scrollIntoView({ block: "nearest" });
          }
        }
        return;
      }

      if (!activeItem) return;

      if (event.key === " ") {
        event.preventDefault();
        toggleTodoMutation.mutate({
          node: activeItem.node,
          nextChecked: activeItem.node.checked !== true,
        });
      } else if (lower === "x" && !isReadOnly) {
        event.preventDefault();
        handleToggleBatchSelect(activeItem.node.id, event.shiftKey);
      } else if (lower === "s" && !isReadOnly) {
        event.preventDefault();
        setWhenOpenNodeId((prev) =>
          prev === activeItem.node.id ? null : activeItem.node.id,
        );
      } else if (lower === "d") {
        event.preventDefault();
        if (!isReadOnly) {
          dispatchOrOpenThreadDialog(
            {
              documentId: activeItem.document.id,
              documentTitle: activeItem.document.title,
              nodeId: activeItem.node.id,
              excerpt: activeItem.node.contentText || activeItem.node.contentMarkdown,
            },
            setDispatchTarget,
          );
        }
      } else if (event.key === "Enter" && whenOpenNodeId === null) {
        event.preventDefault();
        handleJumpToContext(activeItem);
      }
    });

  const kpiGroups: readonly TaskKpiGroup[] = [
    { key: "all", label: t("tasks.groupAll"), count: stats.open },
    { key: "today", label: t("tasks.groupToday"), count: stats.today },
    { key: "overdue", label: t("tasks.groupOverdue"), count: stats.overdue, tone: "warning" },
    { key: "anytime", label: t("tasks.groupAnytime"), count: stats.anytime },
    { key: "ade", label: t("tasks.groupAde"), count: stats.ade, tone: "primary" },
  ];

  const selectedItemsList = useMemo(
    () => allTasks.filter((item) => selectedBatchIds.has(item.node.id)),
    [allTasks, selectedBatchIds],
  );
  const selectedAllCompleted =
    selectedItemsList.length > 0 &&
    selectedItemsList.every((item) => item.node.checked === true);
  const selectedIdsArray = useMemo(() => [...selectedBatchIds], [selectedBatchIds]);

  const detailItem = useMemo(
    () => (detailNodeId ? allTasks.find((tItem) => tItem.node.id === detailNodeId) ?? null : null),
    [allTasks, detailNodeId],
  );

  const activeFilterCount =
    (priorityFilter !== "__all__" ? 1 : 0) +
    (sourceEngineFilter !== "all" ? 1 : 0) +
    (spaceFilter !== "__all__" ? 1 : 0) +
    (tagFilter ? 1 : 0);
  const showQuickAddRow = !isReadOnly && (quickAddExpanded || mutations.hasQuickTokens);

  const applyTaskSavedView = useCallback(
    (view: SavedView | null) => {
      if (!view) {
        setActiveSavedViewId(null);
        setLocalPriorityFilter("__all__");
        setLocalSourceEngineFilter("all");
        setLocalSpaceFilter("__all__");
        setLocalTagFilter("");
        setLocalSearchQuery("");
        updatePreferences({
          tasks: {
            viewMode: "list",
            boardGroupBy: "schedule",
            groupFilter: "today",
            statusFilter: "open",
          },
        });
        onUrlStateChange?.({
          view: "list",
          boardGroup: "schedule",
          group: "today",
          status: "open",
          priority: undefined,
          engine: undefined,
          space: undefined,
          tag: undefined,
          q: undefined,
        });
        return;
      }
      const tf = view.filter.taskFilter ?? {};
      const resolvedStatus = tf.status === "completed" ? "done" : (tf.status ?? "all");
      setActiveSavedViewId(view.id);
      setLocalPriorityFilter(tf.priority ?? "__all__");
      setLocalSourceEngineFilter(tf.sourceEngine ?? "all");
      setLocalSpaceFilter(tf.spaceId ?? "__all__");
      setLocalTagFilter(tf.tag ?? "");
      setLocalSearchQuery(tf.query ?? "");
      updatePreferences({
        tasks: {
          viewMode: tf.viewMode ?? "list",
          boardGroupBy: tf.boardGroup ?? "schedule",
          groupFilter: tf.group ?? "all",
          statusFilter: resolvedStatus,
        },
      });
      onUrlStateChange?.({
        view: tf.viewMode ?? "list",
        boardGroup: tf.boardGroup ?? "schedule",
        group: tf.group ?? "all",
        status: resolvedStatus,
        priority: tf.priority,
        engine: tf.sourceEngine && tf.sourceEngine !== "all" ? tf.sourceEngine : undefined,
        space: tf.spaceId,
        tag: tf.tag,
        q: tf.query?.trim() ? tf.query.trim() : undefined,
      });
    },
    [onUrlStateChange, updatePreferences],
  );

  const clearAllTaskFilters = useCallback(() => {
    setActiveSavedViewId(null);
    setLocalPriorityFilter("__all__");
    setLocalSourceEngineFilter("all");
    setLocalSpaceFilter("__all__");
    setLocalTagFilter("");
    setLocalSearchQuery("");
    updatePreferences({ tasks: { groupFilter: "all", statusFilter: "all" } });
    onUrlStateChange?.({
      group: "all",
      status: "all",
      priority: undefined,
      engine: undefined,
      space: undefined,
      tag: undefined,
      q: undefined,
    });
  }, [onUrlStateChange, updatePreferences]);

  const createTaskSavedViewMutation = useMutation({
    mutationFn: async (name: string) => {
      const taskFilterPayload: SavedViewTaskFilter = {
        viewMode,
        boardGroup: boardGroupBy,
        group: groupFilter,
        status: statusFilter,
        ...(priorityFilter !== "__all__" ? { priority: priorityFilter as TaskPriority } : {}),
        ...(sourceEngineFilter !== "all" ? { sourceEngine: sourceEngineFilter } : {}),
        ...(spaceFilter !== "__all__" ? { spaceId: spaceFilter } : {}),
        ...(tagFilter ? { tag: tagFilter } : {}),
        ...(searchQuery.trim() ? { query: searchQuery.trim() } : {}),
      };
      return client.savedViews.create({
        name: name.trim(),
        filter: {
          target: "tasks",
          taskFilter: taskFilterPayload,
        },
      });
    },
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.savedViews() });
      setActiveSavedViewId(created.id);
      showSuccessToast(t("tasks.savedViewCreated", { name: created.name }));
    },
    onError: (err) => showErrorToast(t("tasks.savedViewActionFailed"), err),
  });

  const deleteTaskSavedViewMutation = useDeleteSavedViewMutation({
    onSuccess: (_, deletedId) => {
      if (activeSavedViewId === deletedId) {
        setActiveSavedViewId(null);
      }
      showSuccessToast(t("tasks.savedViewDeleted"));
    },
    onError: (err) => showErrorToast(t("tasks.savedViewActionFailed"), err),
  });

  return {
    t,
    navigation,
    isReadOnly,
    updatePreferences,
    canvasWidth,
    todayStr,
    tomorrowStr,
    viewMode,
    setViewMode,
    boardGroupBy,
    setBoardGroupBy,
    groupFilter,
    setGroupFilter,
    statusFilter,
    setStatusFilter,
    quickAddPreset,
    setQuickAddPreset,
    showCompletedInAll,
    setShowCompletedInAll,
    showCardDetails,
    setShowCardDetails,
    priorityFilter,
    setPriorityFilter,
    sourceEngineFilter,
    setSourceEngineFilter,
    spaceFilter,
    setSpaceFilter,
    tagFilter,
    setTagFilter,
    searchQuery,
    setSearchQuery,
    dispatchTarget,
    setDispatchTarget,
    quickAddExpanded,
    setQuickAddExpanded,
    filterPopoverOpen,
    setFilterPopoverOpen,
    activeSavedViewId,
    taskSavedViews,
    applyTaskSavedView,
    clearAllTaskFilters,
    createTaskSavedViewMutation,
    deleteTaskSavedViewMutation,
    selectedNodeId,
    setSelectedNodeId,
    detailNodeId,
    setDetailNodeId,
    detailItem,
    selectedBatchIds,
    setSelectedBatchIds,
    clearBatchSelection,
    quickAddInputRef,
    rowRefs,
    tasksQuery,
    isTasksPending,
    allTasksCount: allTasks.length,
    totalTasksCount,
    hasMoreTasks,
    spaces,
    spaceById,
    workspaceDocs,
    stats,
    kpiGroups,
    availableTags,
    filteredTasks,
    bucketedGroups,
    visibleOrderedTasks,
    selectedAllCompleted,
    selectedIdsArray,
    activeFilterCount,
    showQuickAddRow,
    handleJumpToContext,
    handleToggleBatchSelect,
    ...mutations,
  };
}

export type TasksWorkspaceState = ReturnType<typeof useTasksWorkspace>;
