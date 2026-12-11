import {
  asOutlineNodeId,
  asTaskId,
  detectBindingConflicts,
  isPlainRecord,
  isTaskCompleted,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type DocumentTemplate,
  type OutlineNode,
  type OutlineNodeId,
  type TaskId,
  type TaskRecord,
  type ThreadBindingId,
} from "@inkade/core";
import { useMemo } from "react";
import { extractCitationsFromSummary } from "../agents/CitedAnswerCard.tsx";
import type { ComposerDocumentOption } from "../agents/AgentComposerPanel.tsx";
import { filterDocumentsCreatedOnDate, isPendingAdeStatus } from "../shell/daily-studio.ts";
import { shiftDailyDate } from "../shell/dates.ts";
import { hasAppliedDailyTemplate, isRolloverDismissedForDoc } from "./daily-storage.ts";
import { type DailyScheduleBucketKey, findPrevRolloverDocId } from "./selectors.ts";
import { pickDailySerendipityDocs } from "./serendipity.ts";
import type { DailyFocusRailTaskEntry } from "./types.ts";

function resolveBindingOutlineNodeId(binding: AdeThreadBinding): OutlineNodeId | null {
  if (binding.target.entityType === "outline_node") {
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
  const activeTasks = scheduledTasks.filter((task) => task.trashedAt === null);
  const openTasks = activeTasks.filter((task) => !isTaskCompleted(task));

  const bindingsByTaskId = new Map<TaskId, AdeThreadBinding[]>();
  for (const b of allBindings) {
    if (b.target.entityType !== "task") continue;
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

function computeBindingsAndTriage(params: {
  readonly dailyDocId: DocumentId | undefined;
  readonly allDocs: readonly DocumentSummary[];
  readonly docBindings: readonly AdeThreadBinding[];
  readonly allBindings: readonly AdeThreadBinding[];
  readonly recentApprovalIds: ReadonlySet<ThreadBindingId>;
}) {
  const { dailyDocId, allDocs, docBindings, allBindings, recentApprovalIds } = params;
  const isCurrentDailyBinding = (b: AdeThreadBinding): boolean =>
    Boolean(dailyDocId && b.target.entityType === "document" && b.target.entityId === dailyDocId);

  const pendingAdeBindings = [...allBindings]
    .filter((b) => isPendingAdeStatus(b.status))
    .sort((a, b) => {
      const diff = (isCurrentDailyBinding(b) ? 1 : 0) - (isCurrentDailyBinding(a) ? 1 : 0);
      return diff !== 0 ? diff : b.lastSyncedAt.localeCompare(a.lastSyncedAt);
    });
  const bindingsByNode = new Map<OutlineNodeId, AdeThreadBinding[]>();
  for (const b of docBindings) {
    const nodeId = resolveBindingOutlineNodeId(b);
    if (!nodeId) continue;
    const list = bindingsByNode.get(nodeId);
    if (list) list.push(b);
    else bindingsByNode.set(nodeId, [b]);
  }
  const allConflicts = detectBindingConflicts(allBindings);
  const currentDocActiveStepBindings = docBindings.filter(
    (b) => b.status === "running" || (b.progressSteps?.length ?? 0) > 0,
  );
  const currentDocCitationCards: Array<{
    readonly bindingId: string;
    readonly answer: string;
    readonly citations: ReturnType<typeof extractCitationsFromSummary>;
  }> = [];
  for (const b of docBindings) {
    if (!b.lastSummary) continue;
    const citations = extractCitationsFromSummary(b.lastSummary, allDocs);
    if (citations.length > 0) {
      currentDocCitationCards.push({ bindingId: b.id, answer: b.lastSummary, citations });
    }
  }
  const pendingApprovalBindings = allBindings.filter(
    (b) =>
      b.pendingApproval &&
      ((b.status === "waiting_input" && !b.pendingApproval.decision) || recentApprovalIds.has(b.id)),
  );
  const unreadAgentDocsCount = allDocs.filter((d) => d.trashedAt === null && d.unreadAgentUpdate).length;
  const failedBindingsCount = allBindings.filter((b) => b.status === "failed").length;
  const quietTriageTotal =
    pendingApprovalBindings.length + unreadAgentDocsCount + allConflicts.length + failedBindingsCount;
  return {
    pendingAdeBindings,
    bindingsByNode,
    allConflicts,
    currentDocActiveStepBindings,
    currentDocCitationCards,
    pendingApprovalBindings,
    unreadAgentDocsCount,
    failedBindingsCount,
    quietTriageTotal,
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
  readonly extraRolloverDatesById: Map<DocumentId, string>;
  readonly dismissedRolloverDocIds: Set<DocumentId>;
  readonly dismissedTemplateDocIds: Set<DocumentId>;
  readonly recentApprovalIds: ReadonlySet<ThreadBindingId>;
  readonly streamCount: number;
  readonly serendipitySeedOffset: number;
}

function useDailyStreamAndRollover(params: DailyProjectionsInput, activeNodes: readonly OutlineNode[]) {
  const {
    activeDate,
    dailyDoc,
    dailyCreated,
    dailyIsPlaceholderData,
    outlineDocs,
    summaryDailyActivity,
    templates,
    prevNodes,
    extraRolloverDatesById,
    dismissedRolloverDocIds,
    dismissedTemplateDocIds,
    streamCount,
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
  const rolloverDismissed = useMemo(() => {
    if (!dailyDoc || dismissedRolloverDocIds.has(dailyDoc.id)) return true;
    return isRolloverDismissedForDoc(dailyDoc.id);
  }, [dailyDoc, dismissedRolloverDocIds]);
  const rolloverTodos = useMemo(() => {
    if (rolloverDismissed || !prevOutlineDocId) return [];
    return prevNodes.filter((n) => n.deletedAt === null && n.checked === false && !n.rolledOverToDocId);
  }, [rolloverDismissed, prevOutlineDocId, prevNodes]);

  const availableStreamDates = useMemo(() => {
    const existing = new Set<string>();
    for (const entry of summaryDailyActivity) if (entry.documentId && entry.date < activeDate) existing.add(entry.date);
    for (const d of outlineDocs) if (d.trashedAt === null && d.dailyDate && d.dailyDate < activeDate) existing.add(d.dailyDate);
    const sorted = [...existing].sort((a, b) => b.localeCompare(a));
    return sorted.length > 0 ? sorted : Array.from({ length: 7 }, (_, i) => shiftDailyDate(activeDate, -(i + 1)));
  }, [activeDate, outlineDocs, summaryDailyActivity]);

  const visibleStreamDates = useMemo(
    () => availableStreamDates.slice(0, streamCount),
    [availableStreamDates, streamCount],
  );
  const activeDayDatesSet = useMemo(() => {
    const set = new Set<string>();
    for (const entry of summaryDailyActivity) if (entry.documentId) set.add(entry.date);
    for (const d of outlineDocs) if (d.trashedAt === null && d.dailyDate) set.add(d.dailyDate);
    if (dailyDoc && activeNodes.length > 0) set.add(activeDate);
    return set;
  }, [summaryDailyActivity, outlineDocs, dailyDoc, activeNodes.length, activeDate]);

  return {
    rolloverDocDatesById,
    defaultDailyTemplate,
    showManualTemplateOffer,
    prevOutlineDocId,
    rolloverTodos,
    availableStreamDates,
    visibleStreamDates,
    activeDayDatesSet,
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
    recentApprovalIds,
    serendipitySeedOffset,
  } = params;
  const activeNodes = useMemo(() => nodes.filter((n) => n.deletedAt === null), [nodes]);
  const streamAndRollover = useDailyStreamAndRollover(params, activeNodes);
  const workspaceTags = useMemo(() => summaryTags.map((item) => item.tag), [summaryTags]);
  const docsById = useMemo(() => new Map(allDocs.map((d) => [d.id, d])), [allDocs]);
  const initialDailyMentionDocs = useMemo<readonly ComposerDocumentOption[]>(
    () => (dailyDoc ? [{ id: dailyDoc.id, title: dailyDoc.title, kind: dailyDoc.kind, spaceId: dailyDoc.spaceId }] : []),
    [dailyDoc],
  );
  const focusAndSchedule = useMemo(
    () => buildFocusAndScheduleData({ scheduledTasks, allBindings }),
    [allBindings, scheduledTasks],
  );
  const createdTodayDocs = useMemo(
    () => filterDocumentsCreatedOnDate(allDocs, activeDate, dailyDoc?.id),
    [allDocs, activeDate, dailyDoc?.id],
  );
  const composerDocuments = useMemo<ComposerDocumentOption[]>(
    () => allDocs.filter((d) => d.trashedAt === null).map((d) => ({ id: d.id, title: d.title, kind: d.kind, spaceId: d.spaceId })),
    [allDocs],
  );
  const bindingsAndTriage = useMemo(
    () =>
      computeBindingsAndTriage({
        dailyDocId: dailyDoc?.id,
        allDocs,
        docBindings,
        allBindings,
        recentApprovalIds,
      }),
    [dailyDoc?.id, allDocs, docBindings, allBindings, recentApprovalIds],
  );
  const dailyThemeHints = useMemo(() => {
    const tokens = new Set<string>();
    const extractHints = (raw: string) => {
      for (const tagMatch of raw.matchAll(/#([a-zA-Z0-9_\u4e00-\u9fff-]{2,24})/g)) {
        if (tagMatch[1]) tokens.add(tagMatch[1].toLowerCase());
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
        seedOffset: serendipitySeedOffset,
        limit: 3,
        themeHints: dailyThemeHints,
      }),
    [activeDate, allDocs, dailyThemeHints, serendipitySeedOffset],
  );

  return {
    activeNodes,
    workspaceTags,
    initialDailyMentionDocs,
    docsById,
    createdTodayDocs,
    composerDocuments,
    serendipityPicks,
    ...streamAndRollover,
    ...focusAndSchedule,
    ...bindingsAndTriage,
  };
}
