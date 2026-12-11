import {
  type AdeThreadBinding,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { ADE_STATUS_META } from "@inkade/editor/core";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import {
  resolveTaskDisplayTitle,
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
