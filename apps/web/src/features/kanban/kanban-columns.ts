import {
  TASK_PRIORITIES,
  type AdeThreadBinding,
  type OutlineNode,
  type OutlineNodeId,
  type TaskPriority,
} from "@inkade/core";
import { ADE_STATUS_META } from "@inkade/editor/core";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import {
  getTaskPriorityLabelKey,
  resolveTaskDisplayTitle,
  TASK_PRIORITY_STYLES,
  type KanbanGroupMode,
} from "../shared/task-presenters.ts";

export interface KanbanColumnModel {
  readonly id: string;
  readonly title: string;
  readonly count: number;
  readonly accentClass: string;
  readonly cards: readonly OutlineNode[];
  readonly targetParentId: OutlineNodeId | null;
  readonly targetChecked?: boolean | null | undefined;
  readonly targetPriority?: TaskPriority | undefined;
}

export function buildKanbanColumns(options: {
  readonly groupBy: KanbanGroupMode;
  readonly activeNodes: readonly OutlineNode[];
  readonly childrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>;
  readonly bindingsByNode: ReadonlyMap<OutlineNodeId, readonly AdeThreadBinding[]>;
  readonly t: SharedI18nTranslateFn;
}): KanbanColumnModel[] {
  const { groupBy, activeNodes, childrenMap, bindingsByNode, t } = options;

  if (groupBy === "branch") {
    const roots = childrenMap.get(null) ?? [];
    return roots.map((root) => {
      const children = childrenMap.get(root.id) ?? [];
      return {
        id: `branch:${root.id}`,
        title: resolveTaskDisplayTitle(root, t("common.untitled")),
        count: children.length,
        accentClass: "bg-primary",
        cards: children,
        targetParentId: root.id,
      };
    });
  }

  if (groupBy === "priority") {
    const byPriority: Record<TaskPriority, OutlineNode[]> = {
      p1: [],
      p2: [],
      p3: [],
      p4: [],
      none: [],
    };
    for (const node of activeNodes) {
      const nodeBindings = bindingsByNode.get(node.id) ?? [];
      if (node.checked === null && nodeBindings.length === 0) continue;
      const p: TaskPriority = node.priority ?? "none";
      byPriority[p].push(node);
    }

    return TASK_PRIORITIES.map((priority) => {
      const cards = byPriority[priority];
      return {
        id: `priority:${priority}`,
        title: t(getTaskPriorityLabelKey(priority, false)),
        count: cards.length,
        accentClass: TASK_PRIORITY_STYLES[priority].dotClass,
        cards,
        targetParentId: null,
        targetChecked: false,
        targetPriority: priority,
      };
    });
  }

  const todoCards: OutlineNode[] = [];
  const inProgressCards: OutlineNode[] = [];
  const doneCards: OutlineNode[] = [];

  for (const node of activeNodes) {
    const nodeBindings = bindingsByNode.get(node.id) ?? [];
    const hasActiveAde = nodeBindings.some((b) => ADE_STATUS_META[b.status].isActive);

    if (node.checked === true) {
      doneCards.push(node);
    } else if (hasActiveAde) {
      inProgressCards.push(node);
    } else if (node.checked === false) {
      todoCards.push(node);
    }
  }

  return [
    {
      id: "status:todo",
      title: t("outline.kanbanColTodo"),
      count: todoCards.length,
      accentClass: "bg-warning",
      cards: todoCards,
      targetParentId: null,
      targetChecked: false,
    },
    {
      id: "status:in_progress",
      title: t("outline.kanbanColInProgress"),
      count: inProgressCards.length,
      accentClass: "bg-info",
      cards: inProgressCards,
      targetParentId: null,
      targetChecked: false,
    },
    {
      id: "status:done",
      title: t("outline.kanbanColDone"),
      count: doneCards.length,
      accentClass: "bg-success",
      cards: doneCards,
      targetParentId: null,
      targetChecked: true,
    },
  ];
}
