import type { AdeThreadBinding, EntityCommentId, TaskId } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDailyOutline,
  useInkadeDocuments,
  useInkadeEntityComments,
  useInkadeOutlineNodes,
  useInkadeProjects,
  useInkadeSpaces,
  useInkadeTask,
  useInkadeTasks,
  useInkadeTemplates,
  useInkadeWhoami,
  useInkadeWorkflowStates,
  useInkadeWorkspaceMembers,
  useInkadeWorkspaceSummary,
} from "@inkade/client-runtime";
import { useCallback, useMemo, useRef, useState } from "react";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
import { getDailyReviewedAt } from "../shell/daily-studio.ts";
import { getRelativeDailyBadge, getTodayDailyDate } from "../shell/dates.ts";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import {
  openBindingInHostOrTab,
  useReadOnlyMode,
  useShellEnvironment,
} from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useDocumentSplitAndPromote } from "../shell/useDocumentSplitAndPromote.tsx";
import { useTaskConvertNoteMutation } from "../tasks/hooks/useTaskLifecycleMutations.ts";
import { markRolloverDismissedForDoc } from "./daily-storage.ts";
import { findPrevRolloverDocId } from "./selectors.ts";
import type { DailyOutlineViewProps } from "./types.ts";
import { useDailyEffectsAndNav } from "./useDailyEffectsAndNav.ts";
import { useDailyInteractionState } from "./useDailyInteractionState.ts";
import { useDailyMutations } from "./useDailyMutations.ts";
import { useDailyPreferencesAndUi } from "./useDailyPreferencesAndUi.ts";
import { useDailyProjections } from "./useDailyProjections.ts";
import { AUDIT_PRINCIPAL_KINDS, UI_DENSITIES, CORE_ENTITY_TYPES, DOCUMENT_KINDS } from "@inkade/core";

function useDailyWorkspaceQueries(
  activeDate: string,
  isToday: boolean,
  focusCommentId?: EntityCommentId,
) {
  const dailyQuery = useInkadeDailyOutline(activeDate);
  const spacesQuery = useInkadeSpaces();
  const summaryQuery = useInkadeWorkspaceSummary();
  const whoamiQuery = useInkadeWhoami();
  const templatesQuery = useInkadeTemplates("outline");
  const allDocsQuery = useInkadeDocuments({ limit: 300 });
  const outlineDocsQuery = useInkadeDocuments({ kind: DOCUMENT_KINDS.byKey.Outline, limit: 90 });

  const dailyDoc = dailyQuery.data?.document ?? null;
  const nodes = useMemo(() => dailyQuery.data?.nodes ?? [], [dailyQuery.data?.nodes]);
  const prevOutlineDocId = useMemo(
    () => findPrevRolloverDocId(outlineDocsQuery.data ?? [], activeDate),
    [outlineDocsQuery.data, activeDate],
  );
  const prevNodesQuery = useInkadeOutlineNodes(prevOutlineDocId ?? undefined);
  const docBindingsQuery = useWorkspaceThreadBindings(
    dailyDoc?.id ? { targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: dailyDoc.id } : {},
    { enabled: Boolean(dailyDoc?.id) },
  );
  const outlineBindingsQuery = useWorkspaceThreadBindings(
    { targetType: CORE_ENTITY_TYPES.byKey.OutlineNode },
    { enabled: Boolean(dailyDoc?.id) },
  );
  const bindingsQuery = useMemo(() => {
    const activeNodeIds = new Set(
      nodes.filter((node) => node.deletedAt === null).map((node) => String(node.id)),
    );
    const hasDocData = !docBindingsQuery.isPlaceholderData && docBindingsQuery.data !== undefined;
    const hasOutlineData = !outlineBindingsQuery.isPlaceholderData && outlineBindingsQuery.data !== undefined;
    if (!hasDocData && !hasOutlineData) {
      return docBindingsQuery;
    }
    const merged: AdeThreadBinding[] = [];
    const seenIds = new Set<string>();
    if (hasDocData && docBindingsQuery.data) {
      for (const b of docBindingsQuery.data) {
        if (b.target.entityType === CORE_ENTITY_TYPES.byKey.Document && b.target.entityId === dailyDoc?.id && !seenIds.has(b.id)) {
          seenIds.add(b.id);
          merged.push(b);
        }
      }
    }
    if (hasOutlineData && outlineBindingsQuery.data) {
      for (const b of outlineBindingsQuery.data) {
        if (b.target.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode && activeNodeIds.has(b.target.entityId) && !seenIds.has(b.id)) {
          seenIds.add(b.id);
          merged.push(b);
        }
      }
    }
    return {
      ...docBindingsQuery,
      data: merged,
      isPending: docBindingsQuery.isPending && outlineBindingsQuery.isPending,
      isFetching: docBindingsQuery.isFetching || outlineBindingsQuery.isFetching,
      isError: docBindingsQuery.isError && outlineBindingsQuery.isError,
      error: docBindingsQuery.error ?? outlineBindingsQuery.error,
    };
  }, [dailyDoc?.id, docBindingsQuery, nodes, outlineBindingsQuery]);
  const focusCommentQuery = useInkadeEntityComments(
    dailyDoc?.id && focusCommentId ? { targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: dailyDoc.id, limit: 200 } : {},
    { enabled: Boolean(dailyDoc?.id && focusCommentId) },
  );
  const commentFocusNodeId = useMemo(() => {
    if (!focusCommentId) return null;
    const matched = (focusCommentQuery.data ?? []).find((comment) => comment.id === focusCommentId);
    return matched?.anchor?.nodeId ?? null;
  }, [focusCommentId, focusCommentQuery.data]);
  const scheduledForDayQuery = useInkadeTasks({
    scheduledDate: activeDate,
    includeCompleted: true,
    limit: 100,
  });
  const openTasksForRolloverQuery = useInkadeTasks(
    { includeCompleted: false, limit: 200 },
    { enabled: isToday },
  );
  const projectsQuery = useInkadeProjects();
  const workflowStatesQuery = useInkadeWorkflowStates();

  return {
    dailyQuery,
    spacesQuery,
    summaryQuery,
    whoamiQuery,
    templatesQuery,
    allDocsQuery,
    outlineDocsQuery,
    prevNodesQuery,
    bindingsQuery,
    scheduledForDayQuery,
    openTasksForRolloverQuery,
    projectsQuery,
    workflowStatesQuery,
    dailyDoc,
    nodes,
    commentFocusNodeId,
  };
}

function resolveEffectiveFocusNodeId(
  nodes: readonly { readonly id: DailyOutlineViewProps["focusNodeId"]; readonly contentText: string; readonly contentMarkdown: string }[],
  focusNodeId: DailyOutlineViewProps["focusNodeId"],
  commentFocusNodeId: DailyOutlineViewProps["focusNodeId"],
  focusHeading: string | undefined,
): DailyOutlineViewProps["focusNodeId"] {
  if (focusNodeId) return focusNodeId;
  if (commentFocusNodeId) return commentFocusNodeId;
  const normalizedHeading = focusHeading?.trim().toLowerCase() ?? "";
  if (!normalizedHeading) return undefined;
  return nodes.find((node) =>
    (node.contentText || node.contentMarkdown).toLowerCase().includes(normalizedHeading),
  )?.id;
}

function useDailyTaskDetailState(
  scheduledTasks: ReturnType<typeof useInkadeTasks>["data"],
  yesterdayRolloverTasks: ReturnType<typeof useDailyProjections>["yesterdayRolloverTasks"],
) {
  const [detailTaskId, setDetailTaskId] = useState<TaskId | null>(null);
  const detailReturnFocusRef = useRef<HTMLElement | null>(null);
  const openTaskDetail = useCallback((taskId: TaskId): void => {
    detailReturnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDetailTaskId(taskId);
  }, []);
  const closeTaskDetail = useCallback((): void => {
    setDetailTaskId(null);
    const prevEl = detailReturnFocusRef.current;
    detailReturnFocusRef.current = null;
    if (prevEl && prevEl.isConnected) {
      window.requestAnimationFrame(() => prevEl.focus());
    }
  }, []);

  const inDayDetailTask = useMemo(() => {
    if (!detailTaskId) return null;
    const matchedScheduled = (scheduledTasks ?? []).find((item) => item.id === detailTaskId);
    if (matchedScheduled) return matchedScheduled;
    return yesterdayRolloverTasks.find((item) => item.task.id === detailTaskId)?.task ?? null;
  }, [detailTaskId, scheduledTasks, yesterdayRolloverTasks]);
  const fetchedDetailTaskQuery = useInkadeTask(
    detailTaskId && !inDayDetailTask ? detailTaskId : undefined,
    { enabled: Boolean(detailTaskId && !inDayDetailTask) },
  );
  const detailTask =
    inDayDetailTask ??
    (fetchedDetailTaskQuery.data?.id === detailTaskId ? fetchedDetailTaskQuery.data : null);
  const detailTaskLoading = Boolean(detailTaskId && !detailTask && fetchedDetailTaskQuery.isPending);
  const detailTaskUnavailable = Boolean(
    detailTaskId && !detailTask && !fetchedDetailTaskQuery.isPending && fetchedDetailTaskQuery.isError,
  );
  return {
    detailTaskId,
    detailTask,
    detailTaskLoading,
    detailTaskUnavailable,
    openTaskDetail,
    closeTaskDetail,
  };
}

function useDailyWorkspaceMembers(whoami: ReturnType<typeof useInkadeWhoami>["data"]) {
  const memberWorkspaceId =
    whoami?.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User ? whoami.workspaceId : undefined;
  const membersQuery = useInkadeWorkspaceMembers(memberWorkspaceId);
  const members = useMemo(
    () => (membersQuery.data ? membersQuery.data.members : []),
    [membersQuery.data],
  );
  return { members, membersLoaded: membersQuery.isSuccess };
}

export function useDailyWorkspace({
  date,
  focusNodeId,
  focusCommentId,
  focusHeading,
  compact = false,
  readonly: readonlyProp,
  urlState,
  onUrlStateChange,
}: DailyOutlineViewProps = {}) {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const activeDate = date ?? getTodayDailyDate();
  const todayStr = getTodayDailyDate();
  const isToday = activeDate === todayStr;

  const queries = useDailyWorkspaceQueries(activeDate, isToday, focusCommentId);
  const effectiveFocusNodeId = resolveEffectiveFocusNodeId(
    queries.nodes,
    focusNodeId,
    queries.commentFocusNodeId ?? undefined,
    focusHeading,
  );
  const ui = useDailyPreferencesAndUi({
    activeDate,
    focusNodeId: effectiveFocusNodeId,
    focusCommentId,
    focusHeading,
    urlState,
    onUrlStateChange,
  });
  const interactions = useDailyInteractionState();
  const serendipitySectionRef = useRef<HTMLDivElement>(null);

  const spaces = useMemo(() => queries.spacesQuery.data ?? [], [queries.spacesQuery.data]);
  const { promoteOutlineNode } = useDocumentSplitAndPromote(spaces);
  const projections = useDailyProjections({
    activeDate,
    dailyDoc: queries.dailyDoc,
    dailyCreated: Boolean(queries.dailyQuery.data?.created),
    dailyIsPlaceholderData: queries.dailyQuery.isPlaceholderData,
    nodes: queries.nodes,
    allDocs: queries.allDocsQuery.data ?? [],
    outlineDocs: queries.outlineDocsQuery.data ?? [],
    summaryDailyActivity: queries.summaryQuery.data?.dailyActivity ?? [],
    summaryTags: queries.summaryQuery.data?.tags ?? [],
    templates: queries.templatesQuery.data ?? [],
    prevNodes: queries.prevNodesQuery.data ?? [],
    docBindings: queries.bindingsQuery.data ?? [],
    allBindings: queries.bindingsQuery.data ?? [],
    scheduledTasks: queries.scheduledForDayQuery.data ?? [],
    openTasksCandidates: queries.openTasksForRolloverQuery.data,
    isToday,
    extraRolloverDatesById: interactions.extraRolloverDatesById,
    dismissedRolloverDocIds: interactions.dismissedRolloverDocIds,
    dismissedTemplateDocIds: interactions.dismissedTemplateDocIds,
  });

  const openDispatch = useCallback(
    (target: DispatchAdeTarget) => {
      if (!isReadOnly) interactions.setDispatchTarget(target);
    },
    [interactions, isReadOnly],
  );
  const openBindingTarget = useCallback((binding: AdeThreadBinding) => openBindingInHostOrTab(binding), []);

  const dismissRollover = useCallback((): void => {
    if (!queries.dailyDoc) return;
    interactions.setDismissedRolloverDocIds((prev) => new Set(prev).add(queries.dailyDoc!.id));
    markRolloverDismissedForDoc(queries.dailyDoc.id);
  }, [queries.dailyDoc, interactions]);

  const mutations = useDailyMutations({
    t,
    activeDate,
    dailyDoc: queries.dailyDoc,
    spaces,
    prevOutlineDocId: projections.prevOutlineDocId,
    prevOutlineDate: projections.prevOutlineDate,
    rolloverTodos: projections.rolloverTodos,
    dismissRollover,
    quotingDocId: interactions.quotingDocId,
    setQuotingDocId: interactions.setQuotingDocId,
    setExtraRolloverDatesById: interactions.setExtraRolloverDatesById,
    setRecentApprovalIds: interactions.setRecentApprovalIds,
    setSteeringDraftById: interactions.setSteeringDraftById,
  });

  const navAndEffects = useDailyEffectsAndNav({
    t,
    navigation,
    isReadOnly,
    activeDate,
    dailyDoc: queries.dailyDoc,
    dailyCreated: Boolean(queries.dailyQuery.data?.created),
    activeNodes: projections.activeNodes,
    defaultDailyTemplateId: projections.defaultDailyTemplate?.id ?? null,
    applyTemplateMutate: mutations.applyTemplateMutation.mutate,
    allDocs: queries.allDocsQuery.data ?? [],
    setFocusRailOpen: ui.setFocusRailOpen,
    serendipitySectionRef,
    urlView: urlState?.view,
  });

  const detailState = useDailyTaskDetailState(
    queries.scheduledForDayQuery.data,
    projections.yesterdayRolloverTasks,
  );
  const projects = useMemo(() => queries.projectsQuery.data ?? [], [queries.projectsQuery.data]);
  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  const workflowStates = useMemo(
    () => queries.workflowStatesQuery.data ?? [],
    [queries.workflowStatesQuery.data],
  );
  const workflowStatesById = useMemo(
    () => new Map(workflowStates.map((ws) => [ws.id, ws])),
    [workflowStates],
  );
  const { members, membersLoaded } = useDailyWorkspaceMembers(queries.whoamiQuery.data);
  const convertNoteToDocMutation = useTaskConvertNoteMutation({
    t,
    isReadOnly,
    spaces,
    navigation,
  });

  return {
    t, locale, navigation, isReadOnly, isCompact: compact || environment.density === UI_DENSITIES.byKey.Compact,
    activeDate,
    todayStr,
    relBadge: getRelativeDailyBadge(activeDate, todayStr),
    hasExplicitFocusTarget: Boolean(effectiveFocusNodeId || focusCommentId || focusHeading),
    isToday, reviewedAt: getDailyReviewedAt(queries.dailyDoc),
    ...ui, ...interactions, serendipitySectionRef,
    dailyQuery: queries.dailyQuery, summaryQuery: queries.summaryQuery, whoamiQuery: queries.whoamiQuery,
    allDocsQuery: queries.allDocsQuery, bindingsQuery: queries.bindingsQuery,
    dailyDoc: queries.dailyDoc, nodes: queries.nodes, spaces, projects, projectsById,
    members, membersLoaded, convertNoteToDocMutation,
    workflowStates, workflowStatesById,
    ...detailState,
    dismissRollover, promoteOutlineNode,
    ...projections, openDispatch, openBindingTarget, ...navAndEffects, ...mutations,
  };
}

export type DailyWorkspaceState = ReturnType<typeof useDailyWorkspace>;
