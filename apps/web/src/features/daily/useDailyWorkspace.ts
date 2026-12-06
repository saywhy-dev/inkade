import type { AdeThreadBinding } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDailyOutline,
  useInkadeDocuments,
  useInkadeOutlineNodes,
  useInkadeSpaces,
  useInkadeTasks,
  useInkadeTemplates,
  useInkadeThreadBindings,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
} from "@inkade/sdk/react";
import { useCallback, useMemo, useRef } from "react";
import { getDailyReviewedAt } from "../shell/daily-studio.ts";
import { getRelativeDailyBadge, getTodayDailyDate } from "../shell/dates.ts";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import {
  dispatchOrOpenThreadDialog,
  openBindingInHostOrTab,
  useReadOnlyMode,
  useShellEnvironment,
} from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useDocumentSplitAndPromote } from "../shell/useDocumentSplitAndPromote.tsx";
import { markRolloverDismissedForDoc } from "./daily-storage.ts";
import { findPrevRolloverDocId } from "./selectors.ts";
import type { DailyOutlineViewProps } from "./types.ts";
import { useDailyEffectsAndNav } from "./useDailyEffectsAndNav.ts";
import { useDailyInteractionState } from "./useDailyInteractionState.ts";
import { useDailyMutations } from "./useDailyMutations.ts";
import { useDailyPreferencesAndUi } from "./useDailyPreferencesAndUi.ts";
import { useDailyProjections } from "./useDailyProjections.ts";

function useDailyWorkspaceQueries(activeDate: string) {
  const dailyQuery = useInkadeDailyOutline(activeDate);
  const spacesQuery = useInkadeSpaces();
  const summaryQuery = useInkadeWorkspaceSummary();
  const whoamiQuery = useInkadeWhoami();
  const templatesQuery = useInkadeTemplates("outline");
  const allDocsQuery = useInkadeDocuments({ limit: 300 });
  const outlineDocsQuery = useInkadeDocuments({ kind: "outline", limit: 90 });

  const dailyDoc = dailyQuery.data?.document ?? null;
  const nodes = useMemo(() => dailyQuery.data?.nodes ?? [], [dailyQuery.data?.nodes]);
  const prevOutlineDocId = useMemo(
    () => findPrevRolloverDocId(outlineDocsQuery.data ?? [], activeDate),
    [outlineDocsQuery.data, activeDate],
  );
  const prevNodesQuery = useInkadeOutlineNodes(prevOutlineDocId ?? undefined);
  const bindingsQuery = useInkadeThreadBindings(dailyDoc?.id ? { documentId: dailyDoc.id } : {}, {
    enabled: Boolean(dailyDoc?.id),
  });
  const allBindingsQuery = useInkadeThreadBindings({});
  const scheduledForDayQuery = useInkadeTasks({ status: "open", scheduledDate: activeDate, limit: 100 });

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
    allBindingsQuery,
    scheduledForDayQuery,
    dailyDoc,
    nodes,
  };
}

export function useDailyWorkspace({
  date,
  focusNodeId,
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

  const ui = useDailyPreferencesAndUi({ activeDate, focusNodeId, urlState, onUrlStateChange });
  const interactions = useDailyInteractionState();
  const streamSentinelRef = useRef<HTMLDivElement>(null);
  const serendipitySectionRef = useRef<HTMLDivElement>(null);
  const queries = useDailyWorkspaceQueries(activeDate);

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
    allBindings: queries.allBindingsQuery.data ?? [],
    scheduledTasks: queries.scheduledForDayQuery.data ?? [],
    extraRolloverDatesById: interactions.extraRolloverDatesById,
    dismissedRolloverDocIds: interactions.dismissedRolloverDocIds,
    dismissedTemplateDocIds: interactions.dismissedTemplateDocIds,
    recentApprovalIds: interactions.recentApprovalIds,
    streamCount: ui.streamCount,
    serendipitySeedOffset: interactions.serendipitySeedOffset,
  });

  const openDispatch = useCallback(
    (target: DispatchAdeTarget) => { if (!isReadOnly) dispatchOrOpenThreadDialog(target, interactions.setDispatchTarget); },
    [interactions.setDispatchTarget, isReadOnly],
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
    docsById: projections.docsById,
    prevOutlineDocId: projections.prevOutlineDocId,
    rolloverTodos: projections.rolloverTodos,
    dismissRollover,
    quotingDocId: interactions.quotingDocId,
    setQuotingDocId: interactions.setQuotingDocId,
    setExtraRolloverDatesById: interactions.setExtraRolloverDatesById,
    setSchedulePopoverTaskId: interactions.setSchedulePopoverTaskId,
    setRecentApprovalIds: interactions.setRecentApprovalIds,
    setSteeringDraftById: interactions.setSteeringDraftById,
  });

  const navAndEffects = useDailyEffectsAndNav({
    t,
    navigation,
    activeDate,
    dailyDoc: queries.dailyDoc,
    dailyCreated: Boolean(queries.dailyQuery.data?.created),
    activeNodes: projections.activeNodes,
    defaultDailyTemplateId: projections.defaultDailyTemplate?.id ?? null,
    applyTemplateMutate: mutations.applyTemplateMutation.mutate,
    allDocs: queries.allDocsQuery.data ?? [],
    streamMode: ui.streamMode,
    availableStreamDatesLength: projections.availableStreamDates.length,
    setStreamCount: ui.setStreamCount,
    setFocusRailOpen: ui.setFocusRailOpen,
    setViewMode: ui.setViewMode,
    streamSentinelRef,
    serendipitySectionRef,
  });

  const todayStr = getTodayDailyDate();
  return {
    t,
    locale,
    navigation,
    isReadOnly,
    isCompact: compact || environment.density === "compact",
    activeDate,
    todayStr,
    relBadge: getRelativeDailyBadge(activeDate, todayStr),
    isToday: activeDate === todayStr,
    reviewedAt: getDailyReviewedAt(queries.dailyDoc),
    ...ui,
    ...interactions,
    streamSentinelRef,
    serendipitySectionRef,
    dailyQuery: queries.dailyQuery,
    summaryQuery: queries.summaryQuery,
    whoamiQuery: queries.whoamiQuery,
    allDocsQuery: queries.allDocsQuery,
    allBindingsQuery: queries.allBindingsQuery,
    bindingsQuery: queries.bindingsQuery,
    dailyDoc: queries.dailyDoc,
    nodes: queries.nodes,
    spaces,
    dismissRollover,
    promoteOutlineNode,
    ...projections,
    openDispatch,
    openBindingTarget,
    ...navAndEffects,
    ...mutations,
  };
}

export type DailyWorkspaceState = ReturnType<typeof useDailyWorkspace>;
