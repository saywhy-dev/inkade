import {
  asOutlineNodeId,
  asTaskId,
  CORE_ENTITY_TYPES,
  isPlainRecord,
  isTaskCompleted,
  projectYesterdayRolloverTasks,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type DocumentTemplate,
  type OutlineNode,
  type OutlineNodeId,
  type ProjectedYesterdayRolloverItem,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { createInlineTagRegex, dedupeTaskInstances } from "@inkade/core/pure";
import { useMemo } from "react";
import { filterDocumentsCreatedOnDate } from "../shell/daily-studio.ts";
import { hasAppliedDailyTemplate, isRolloverDismissedForDoc } from "./daily-storage.ts";
import { type DailyScheduleBucketKey, findPrevRolloverDocId } from "./selectors.ts";
import { pickDailySerendipityDocs } from "./serendipity.ts";
import type { DailyFocusRailTaskEntry } from "./types.ts";

function resolveBindingOutlineNodeId(binding: AdeThreadBinding): OutlineNodeId | null {
  if (binding.target.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    return asOutlineNodeId(binding.target.entityId);
  }
  if (
    isPlainRecord(binding.anchor) &&
    typeof binding.anchor.nodeId === "string" &&
    binding.anchor.nodeId.trim()
  ) {
    return asOutlineNodeId(binding.anchor.nodeId);
  }
  return null;
}

function buildFocusAndScheduleData(params: {
  readonly scheduledTasks: readonly TaskRecord[];
  readonly allBindings: readonly AdeThreadBinding[];
}) {
  const { scheduledTasks, allBindings } = params;
  const activeTasks = dedupeTaskInstances(
    scheduledTasks.filter((task) => task.trashedAt === null),
    (task) => ({ taskId: task.id, instanceDate: task.scheduledDate }),
  );
  const openTasks = activeTasks.filter((task) => !isTaskCompleted(task));

  const bindingsByTaskId = new Map<TaskId, AdeThreadBinding[]>();
  for (const b of allBindings) {
    if (b.target.entityType !== CORE_ENTITY_TYPES.byKey.Task) continue;
    const tid = asTaskId(b.target.entityId);
    const list = bindingsByTaskId.get(tid) ?? [];
    list.push(b);
    bindingsByTaskId.set(tid, list);
  }

  const focusRailTasks: readonly DailyFocusRailTaskEntry[] = openTasks.map((task) => ({
    task,
    bindings: bindingsByTaskId.get(task.id) ?? [],
  }));

  const scheduleBuckets: Record<DailyScheduleBucketKey, DailyFocusRailTaskEntry[]> = {
    morning: [],
    afternoon: [],
    evening: [],
    unslotted: [],
  };
  for (const entry of focusRailTasks) {
    scheduleBuckets[entry.task.scheduledSlot ?? "unslotted"].push(entry);
  }
  const totalPlannedMinutes = focusRailTasks.reduce(
    (sum, entry) => sum + (entry.task.durationMin ?? 0),
    0,
  );

  return {
    focusTasks: activeTasks,
    openFocusTasks: openTasks,
    dayTotalTasks: activeTasks.length,
    dayDoneTasks: activeTasks.length - openTasks.length,
    focusRailTasks,
    scheduleBuckets,
    totalPlannedMinutes,
    bindingsByTaskId,
  };
}

function indexBindingsByNode(
  docBindings: readonly AdeThreadBinding[],
  allDocs: readonly DocumentSummary[],
) {
  const bindingsByNode = new Map<OutlineNodeId, AdeThreadBinding[]>();
  for (const b of docBindings) {
    const nodeId = resolveBindingOutlineNodeId(b);
    if (!nodeId) continue;
    const list = bindingsByNode.get(nodeId);
    if (list) list.push(b);
    else bindingsByNode.set(nodeId, [b]);
  }
  return {
    bindingsByNode,
    unreadAgentDocsCount: allDocs.filter((d) => d.trashedAt === null && d.unreadAgentUpdate).length,
  };
}

export interface DailyProjectionsInput {
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
  readonly dailyCreated: boolean;
  readonly dailyIsPlaceholderData: boolean;
  readonly nodes: readonly OutlineNode[];
  readonly allDocs: readonly DocumentSummary[];
  readonly outlineDocs: readonly DocumentSummary[];
  readonly summaryDailyActivity: readonly { readonly date: string; readonly documentId: DocumentId | null }[];
  readonly summaryTags: readonly { readonly tag: string }[];
  readonly templates: readonly DocumentTemplate[];
  readonly prevNodes: readonly OutlineNode[];
  readonly docBindings: readonly AdeThreadBinding[];
  readonly allBindings: readonly AdeThreadBinding[];
  readonly scheduledTasks: readonly TaskRecord[];
  readonly openTasksCandidates?: readonly TaskRecord[] | undefined;
  readonly isToday?: boolean | undefined;
  readonly extraRolloverDatesById: Map<DocumentId, string>;
  readonly dismissedRolloverDocIds: Set<DocumentId>;
  readonly dismissedTemplateDocIds: Set<DocumentId>;
}

function useDailyRolloverAndTemplate(params: DailyProjectionsInput, activeNodes: readonly OutlineNode[]) {
  const {
    activeDate,
    dailyDoc,
    dailyCreated,
    dailyIsPlaceholderData,
    outlineDocs,
    templates,
    prevNodes,
    extraRolloverDatesById,
    dismissedRolloverDocIds,
    dismissedTemplateDocIds,
  } = params;

  const rolloverDocDatesById = useMemo(() => {
    const map = new Map<DocumentId, string>();
    for (const d of outlineDocs) if (d.dailyDate) map.set(d.id, d.dailyDate);
    for (const [k, v] of extraRolloverDatesById) map.set(k, v);
    return map;
  }, [outlineDocs, extraRolloverDatesById]);

  const defaultDailyTemplate = useMemo(
    () => templates.find((tpl) => tpl.isDefaultDaily) ?? null,
    [templates],
  );
  const showManualTemplateOffer = useMemo(() => {
    if (!dailyDoc || !defaultDailyTemplate || dailyIsPlaceholderData || dailyCreated || activeNodes.length > 0) {
      return false;
    }
    if (dismissedTemplateDocIds.has(dailyDoc.id)) return false;
    return !hasAppliedDailyTemplate(dailyDoc.id);
  }, [activeNodes.length, dailyDoc, dailyCreated, dailyIsPlaceholderData, defaultDailyTemplate, dismissedTemplateDocIds]);

  const prevOutlineDocId = useMemo(
    () => findPrevRolloverDocId(outlineDocs, activeDate),
    [outlineDocs, activeDate],
  );
  const prevOutlineDate = useMemo(() => {
    if (!prevOutlineDocId) return null;
    return rolloverDocDatesById.get(prevOutlineDocId) ?? null;
  }, [prevOutlineDocId, rolloverDocDatesById]);
  const rolloverDismissed = useMemo(() => {
    if (!dailyDoc || dismissedRolloverDocIds.has(dailyDoc.id)) return true;
    return isRolloverDismissedForDoc(dailyDoc.id);
  }, [dailyDoc, dismissedRolloverDocIds]);
  const rolloverTodos = useMemo(() => {
    if (rolloverDismissed || !prevOutlineDocId) return [];
    return prevNodes.filter((n) => n.deletedAt === null && n.checked === false && !n.rolledOverToDocId);
  }, [rolloverDismissed, prevOutlineDocId, prevNodes]);

  return {
    rolloverDocDatesById,
    defaultDailyTemplate,
    showManualTemplateOffer,
    prevOutlineDocId,
    prevOutlineDate,
    rolloverTodos,
  };
}

export function useDailyProjections(params: DailyProjectionsInput) {
  const {
    activeDate,
    dailyDoc,
    nodes,
    allDocs,
    summaryTags,
    docBindings,
    allBindings,
    scheduledTasks,
  } = params;
  const activeNodes = useMemo(() => nodes.filter((n) => n.deletedAt === null), [nodes]);
  const rolloverAndTemplate = useDailyRolloverAndTemplate(params, activeNodes);
  const workspaceTags = useMemo(() => summaryTags.map((item) => item.tag), [summaryTags]);
  const docsById = useMemo(() => new Map(allDocs.map((d) => [d.id, d])), [allDocs]);
  const focusAndSchedule = useMemo(
    () => buildFocusAndScheduleData({ scheduledTasks, allBindings }),
    [allBindings, scheduledTasks],
  );
  const yesterdayRolloverTasks = useMemo<readonly ProjectedYesterdayRolloverItem<TaskRecord>[]>(() => {
    if (!params.isToday || !params.openTasksCandidates || params.openTasksCandidates.length === 0) {
      return [];
    }
    return projectYesterdayRolloverTasks({
      activeDate,
      candidates: params.openTasksCandidates,
      todayScheduledTasks: scheduledTasks,
    });
  }, [activeDate, params.isToday, params.openTasksCandidates, scheduledTasks]);
  const createdTodayDocs = useMemo(
    () => filterDocumentsCreatedOnDate(allDocs, activeDate, dailyDoc?.id),
    [allDocs, activeDate, dailyDoc?.id],
  );
  const bindingIndex = useMemo(
    () => indexBindingsByNode(docBindings, allDocs),
    [docBindings, allDocs],
  );
  const dailyThemeHints = useMemo(() => {
    const tokens = new Set<string>();
    const extractHints = (raw: string) => {
      for (const tagMatch of raw.matchAll(createInlineTagRegex("g"))) {
        const tag = tagMatch[2];
        if (tag && tag.length >= 2 && tag.length <= 24) tokens.add(tag.toLowerCase());
      }
      for (const word of raw
        .replace(/[^\p{L}\p{N}\s-]/gu, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3 && w.length <= 24)) {
        tokens.add(word.toLowerCase());
        if (tokens.size >= 24) break;
      }
    };
    for (const node of activeNodes.slice(0, 12)) {
      extractHints(node.contentText || node.contentMarkdown);
      if (tokens.size >= 24) break;
    }
    for (const task of scheduledTasks.slice(0, 8)) {
      extractHints(task.title);
      for (const tag of task.tags) tokens.add(tag.toLowerCase());
      if (tokens.size >= 24) break;
    }
    return [...tokens].slice(0, 20);
  }, [activeNodes, scheduledTasks]);

  const serendipityPicks = useMemo(
    () =>
      pickDailySerendipityDocs(allDocs, {
        dateKey: activeDate,
        limit: 3,
        themeHints: dailyThemeHints,
      }),
    [activeDate, allDocs, dailyThemeHints],
  );

  return {
    activeNodes,
    workspaceTags,
    docsById,
    createdTodayDocs,
    serendipityPicks,
    yesterdayRolloverTasks,
    ...rolloverAndTemplate,
    ...focusAndSchedule,
    ...bindingIndex,
  };
}
