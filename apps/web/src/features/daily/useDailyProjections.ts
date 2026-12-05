import {
  type AdeThreadBinding,
  detectBindingConflicts,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type DocumentTemplate,
  type OutlineNode,
  type OutlineNodeId,
  type TaskScheduleSlot,
  type ThreadBindingId,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useMemo } from "react";
import { extractCitationsFromSummary } from "../agents/CitedAnswerCard.tsx";
import type { ComposerDocumentOption } from "../agents/AgentComposerPanel.tsx";
import { filterDocumentsCreatedOnDate, isPendingAdeStatus } from "../shell/daily-studio.ts";
import { shiftDailyDate } from "../shell/dates.ts";
import { pickDailySerendipityDocs } from "./serendipity.ts";
import { type DailyFocusRailTaskEntry, findPrevRolloverDocId } from "./types.ts";

function buildFocusAndScheduleData(params: {
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
  readonly activeNodes: readonly OutlineNode[];
  readonly scheduledTasks: readonly WorkspaceTaskItem[];
}) {
  const { activeDate, dailyDoc, activeNodes, scheduledTasks } = params;
  const focusTasks = activeNodes.filter((n) => n.checked !== null);
  const openFocusTasks = activeNodes.filter((n) => n.checked === false);
  const externalScheduledTasks = scheduledTasks.filter(
    (item) => item.node.checked === false && dailyDoc !== null && item.node.documentId !== dailyDoc.id,
  );
  const focusRailTasks: readonly DailyFocusRailTaskEntry[] = [
    ...openFocusTasks
      .filter((task) => !task.scheduledDate || task.scheduledDate === activeDate)
      .map((task) => ({ node: task, isExternal: false, documentTitle: dailyDoc?.title ?? activeDate })),
    ...externalScheduledTasks.map((item) => ({ node: item.node, isExternal: true, documentTitle: item.document.title })),
  ];
  const scheduleBuckets: Record<TaskScheduleSlot, DailyFocusRailTaskEntry[]> = { today: [], morning: [], afternoon: [], evening: [] };
  for (const entry of focusRailTasks) scheduleBuckets[entry.node.scheduledSlot ?? "today"].push(entry);
  const totalPlannedMinutes = focusRailTasks.reduce((sum, entry) => sum + (entry.node.durationMin ?? 0), 0);

  return {
    focusTasks,
    openFocusTasks,
    dayTotalTasks: focusTasks.length,
    dayDoneTasks: focusTasks.length - openFocusTasks.length,
    externalScheduledTasks,
    focusRailTasks,
    scheduleBuckets,
    totalPlannedMinutes,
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
  const pendingAdeBindings = [...allBindings]
    .filter((b) => isPendingAdeStatus(b.status))
    .sort((a, b) => {
      const diff = (b.documentId === dailyDocId ? 1 : 0) - (a.documentId === dailyDocId ? 1 : 0);
      return diff !== 0 ? diff : b.lastSyncedAt.localeCompare(a.lastSyncedAt);
    });
  const bindingsByNode = new Map<OutlineNodeId, AdeThreadBinding[]>();
  for (const b of docBindings) {
    if (!b.nodeId) continue;
    const list = bindingsByNode.get(b.nodeId);
    if (list) list.push(b);
    else bindingsByNode.set(b.nodeId, [b]);
  }
  const allConflicts = detectBindingConflicts(allBindings);
  const currentDocActiveStepBindings = docBindings.filter((b) => b.status === "running" || (b.progressSteps?.length ?? 0) > 0);
  const currentDocCitationCards: Array<{ readonly bindingId: string; readonly answer: string; readonly citations: ReturnType<typeof extractCitationsFromSummary> }> = [];
  for (const b of docBindings) {
    if (!b.lastSummary) continue;
    const citations = extractCitationsFromSummary(b.lastSummary, allDocs);
    if (citations.length > 0) currentDocCitationCards.push({ bindingId: b.id, answer: b.lastSummary, citations });
  }
  const pendingApprovalBindings = allBindings.filter(
    (b) => b.pendingApproval && ((b.status === "waiting_input" && !b.pendingApproval.decision) || recentApprovalIds.has(b.id)),
  );
  const unreadAgentDocsCount = allDocs.filter((d) => d.trashedAt === null && d.unreadAgentUpdate).length;
  const failedBindingsCount = allBindings.filter((b) => b.status === "failed").length;
  const quietTriageTotal = pendingApprovalBindings.length + unreadAgentDocsCount + allConflicts.length + failedBindingsCount;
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
  readonly scheduledTasks: readonly WorkspaceTaskItem[];
  readonly extraRolloverDatesById: Map<DocumentId, string>;
  readonly dismissedRolloverDocIds: Set<DocumentId>;
  readonly dismissedTemplateDocIds: Set<DocumentId>;
  readonly recentApprovalIds: ReadonlySet<ThreadBindingId>;
  readonly streamCount: number;
  readonly serendipitySeedOffset: number;
}

function useDailyStreamAndRollover(params: DailyProjectionsInput, activeNodes: readonly OutlineNode[]) {
  const {
    activeDate, dailyDoc, dailyCreated, dailyIsPlaceholderData, outlineDocs, summaryDailyActivity,
    templates, prevNodes, extraRolloverDatesById, dismissedRolloverDocIds, dismissedTemplateDocIds, streamCount,
  } = params;

  const rolloverDocDatesById = useMemo(() => {
    const map = new Map<DocumentId, string>();
    for (const d of outlineDocs) if (d.dailyDate) map.set(d.id, d.dailyDate);
    for (const [k, v] of extraRolloverDatesById) map.set(k, v);
    return map;
  }, [outlineDocs, extraRolloverDatesById]);

  const defaultDailyTemplate = useMemo(() => templates.find((tpl) => tpl.isDefaultDaily) ?? null, [templates]);
  const showManualTemplateOffer = useMemo(() => {
    if (!dailyDoc || !defaultDailyTemplate || dailyIsPlaceholderData || dailyCreated || activeNodes.length > 0) return false;
    if (dismissedTemplateDocIds.has(dailyDoc.id)) return false;
    try { return window.localStorage.getItem(`inkade:daily-tpl-applied:${dailyDoc.id}`) !== "1"; } catch { return true; }
  }, [activeNodes.length, dailyDoc, dailyCreated, dailyIsPlaceholderData, defaultDailyTemplate, dismissedTemplateDocIds]);

  const prevOutlineDocId = useMemo(() => findPrevRolloverDocId(outlineDocs, activeDate), [outlineDocs, activeDate]);
  const rolloverDismissed = useMemo(() => {
    if (!dailyDoc || dismissedRolloverDocIds.has(dailyDoc.id)) return true;
    try { return window.localStorage.getItem(`inkade:rollover-dismissed:${dailyDoc.id}`) === "1"; } catch { return false; }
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

  const visibleStreamDates = useMemo(() => availableStreamDates.slice(0, streamCount), [availableStreamDates, streamCount]);
  const activeDayDatesSet = useMemo(() => {
    const set = new Set<string>();
    for (const entry of summaryDailyActivity) if (entry.documentId) set.add(entry.date);
    for (const d of outlineDocs) if (d.trashedAt === null && d.dailyDate) set.add(d.dailyDate);
    if (dailyDoc && activeNodes.length > 0) set.add(activeDate);
    return set;
  }, [summaryDailyActivity, outlineDocs, dailyDoc, activeNodes.length, activeDate]);

  return { rolloverDocDatesById, defaultDailyTemplate, showManualTemplateOffer, prevOutlineDocId, rolloverTodos, availableStreamDates, visibleStreamDates, activeDayDatesSet };
}

export function useDailyProjections(params: DailyProjectionsInput) {
  const { activeDate, dailyDoc, nodes, allDocs, summaryTags, docBindings, allBindings, scheduledTasks, recentApprovalIds, serendipitySeedOffset } = params;
  const activeNodes = useMemo(() => nodes.filter((n) => n.deletedAt === null), [nodes]);
  const streamAndRollover = useDailyStreamAndRollover(params, activeNodes);
  const workspaceTags = useMemo(() => summaryTags.map((item) => item.tag), [summaryTags]);
  const docsById = useMemo(() => new Map(allDocs.map((d) => [d.id, d])), [allDocs]);
  const initialDailyMentionDocs = useMemo<readonly ComposerDocumentOption[]>(
    () => (dailyDoc ? [{ id: dailyDoc.id, title: dailyDoc.title, kind: dailyDoc.kind, spaceId: dailyDoc.spaceId }] : []),
    [dailyDoc],
  );
  const focusAndSchedule = useMemo(
    () => buildFocusAndScheduleData({ activeDate, dailyDoc, activeNodes, scheduledTasks }),
    [activeDate, dailyDoc, activeNodes, scheduledTasks],
  );
  const createdTodayDocs = useMemo(() => filterDocumentsCreatedOnDate(allDocs, activeDate, dailyDoc?.id), [allDocs, activeDate, dailyDoc?.id]);
  const composerDocuments = useMemo<ComposerDocumentOption[]>(
    () => allDocs.filter((d) => d.trashedAt === null).map((d) => ({ id: d.id, title: d.title, kind: d.kind, spaceId: d.spaceId })),
    [allDocs],
  );
  const bindingsAndTriage = useMemo(
    () => computeBindingsAndTriage({ dailyDocId: dailyDoc?.id, allDocs, docBindings, allBindings, recentApprovalIds }),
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
      extractHints(task.node.contentText || task.node.contentMarkdown);
      for (const tag of task.document.tags) tokens.add(tag.toLowerCase());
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
