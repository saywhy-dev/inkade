import {
  compareOrderKeys,
  type OutlineNode,
  type OutlineNodeId,
  type TaskPriority,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import {
  CalendarIcon,
  CheckCircleIcon,
  CheckSquareIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FlagIcon,
  Link2Icon,
  ListIndentDecreaseIcon,
  ListIndentIncreaseIcon,
  SendIcon,
  TargetIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type { EntityContextMenuEntry } from "../shell/EntityContextMenu.tsx";
import type { TaskSchedulePresetId } from "../shell/EntityContextMenus.tsx";

export type DailyMenuTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export interface DailyOutlineNodeContextMenuParams {
  readonly node: OutlineNode;
  readonly activeNodes: readonly OutlineNode[];
  readonly focusRootId: OutlineNodeId | null;
  readonly isReadOnly: boolean;
  readonly onToggleComplete: () => void;
  readonly onConvertToTodo: () => void;
  readonly onOpenDetails: () => void;
  readonly onZoomIn: () => void;
  readonly onToggleCollapse?: () => void;
  readonly onIndent?: () => void;
  readonly onOutdent?: () => void;
  readonly onSchedulePreset: (preset: TaskSchedulePresetId) => void;
  readonly onSetPriority: (priority: TaskPriority | null) => void;
  readonly onCopyBlockLink: () => void;
  readonly onConvertToDoc: () => void;
  readonly onDispatchAde: () => void;
  readonly onDelete: () => void;
}

function buildScheduleSubEntry(
  onSchedulePreset: (preset: TaskSchedulePresetId) => void,
  t: DailyMenuTranslateFn,
): EntityContextMenuEntry {
  return {
    kind: "sub",
    id: "schedule-sub",
    label: t("common.contextSchedule"),
    icon: <CalendarIcon className="size-3.5" />,
    items: [
      { kind: "item", id: "sched-today", label: t("tasks.whenToday"), onSelect: () => onSchedulePreset("today") },
      { kind: "item", id: "sched-tonight", label: t("tasks.whenTonight"), onSelect: () => onSchedulePreset("tonight") },
      { kind: "item", id: "sched-tomorrow", label: t("tasks.whenTomorrow"), onSelect: () => onSchedulePreset("tomorrow") },
      { kind: "item", id: "sched-anytime", label: t("tasks.whenAnytime"), onSelect: () => onSchedulePreset("anytime") },
    ],
  };
}

function buildPrioritySubEntry(
  onSetPriority: (priority: TaskPriority | null) => void,
  t: DailyMenuTranslateFn,
): EntityContextMenuEntry {
  return {
    kind: "sub",
    id: "priority-sub",
    label: t("common.contextPriority"),
    icon: <FlagIcon className="size-3.5" />,
    items: [
      { kind: "item", id: "prio-p1", label: t("tasks.priorityP1"), onSelect: () => onSetPriority("p1") },
      { kind: "item", id: "prio-p2", label: t("tasks.priorityP2"), onSelect: () => onSetPriority("p2") },
      { kind: "item", id: "prio-p3", label: t("tasks.priorityP3"), onSelect: () => onSetPriority("p3") },
      { kind: "item", id: "prio-p4", label: t("tasks.priorityP4"), onSelect: () => onSetPriority("p4") },
      { kind: "item", id: "prio-none", label: t("common.none"), onSelect: () => onSetPriority("none") },
    ],
  };
}

function buildPrimaryAndStructureEntries(
  params: DailyOutlineNodeContextMenuParams,
  isTodo: boolean,
  hasChildren: boolean,
  canIndent: boolean,
  canOutdent: boolean,
  t: DailyMenuTranslateFn,
): EntityContextMenuEntry[] {
  const { node, isReadOnly } = params;
  const entries: EntityContextMenuEntry[] = [];

  if (!isReadOnly) {
    entries.push(
      isTodo
        ? {
            kind: "item",
            id: "toggle-complete",
            label: t("common.contextToggleComplete"),
            icon: <CheckCircleIcon className="size-3.5" />,
            shortcut: "Space",
            onSelect: params.onToggleComplete,
          }
        : {
            kind: "item",
            id: "convert-todo",
            label: t("common.contextConvertToTodo"),
            icon: <CheckSquareIcon className="size-3.5" />,
            shortcut: "⌘↵",
            onSelect: params.onConvertToTodo,
          },
    );
  }

  entries.push({
    kind: "item",
    id: "zoom-in",
    label: t("outline.zoomIntoNode"),
    icon: <TargetIcon className="size-3.5" />,
    onSelect: params.onZoomIn,
  });

  if (isTodo) {
    entries.push({
      kind: "item",
      id: "open-details",
      label: t("common.contextOpenDetails"),
      icon: <ExternalLinkIcon className="size-3.5" />,
      shortcut: "⏎",
      onSelect: params.onOpenDetails,
    });
  }

  if (hasChildren && params.onToggleCollapse) {
    entries.push({
      kind: "item",
      id: "toggle-collapse",
      label: node.collapsed ? t("outline.expandSubtree") : t("outline.collapseSubtree"),
      icon: node.collapsed
        ? <ChevronsUpDownIcon className="size-3.5" />
        : <ChevronsDownUpIcon className="size-3.5" />,
      onSelect: params.onToggleCollapse,
    });
  }

  if (!isReadOnly && (params.onIndent || params.onOutdent)) {
    entries.push({ kind: "separator", id: "sep-structure" });
    if (params.onIndent) {
      entries.push({
        kind: "item",
        id: "indent",
        label: t("outline.indent"),
        icon: <ListIndentIncreaseIcon className="size-3.5" />,
        shortcut: "⇥",
        disabled: !canIndent,
        onSelect: params.onIndent,
      });
    }
    if (params.onOutdent) {
      entries.push({
        kind: "item",
        id: "outdent",
        label: t("outline.outdent"),
        icon: <ListIndentDecreaseIcon className="size-3.5" />,
        shortcut: "⇧⇥",
        disabled: !canOutdent,
        onSelect: params.onOutdent,
      });
    }
  }

  return entries;
}

export function buildDailyOutlineNodeContextMenuEntries(
  params: DailyOutlineNodeContextMenuParams,
  t: DailyMenuTranslateFn,
): EntityContextMenuEntry[] {
  const { node, activeNodes, focusRootId, isReadOnly } = params;
  const isTodo = node.checked !== null;
  const hasChildren = activeNodes.some((entry) => entry.parentNodeId === node.id);
  const siblings = activeNodes
    .filter((entry) => entry.parentNodeId === node.parentNodeId)
    .sort((a, b) => compareOrderKeys(a.orderKey, b.orderKey));
  const canIndent = siblings.findIndex((entry) => entry.id === node.id) > 0;
  const canOutdent = node.parentNodeId !== null && node.parentNodeId !== focusRootId;

  const entries = buildPrimaryAndStructureEntries(
    params,
    isTodo,
    hasChildren,
    canIndent,
    canOutdent,
    t,
  );

  if (isTodo && !isReadOnly) {
    entries.push(
      { kind: "separator", id: "sep-task-props" },
      buildScheduleSubEntry(params.onSchedulePreset, t),
      buildPrioritySubEntry(params.onSetPriority, t),
    );
  }

  entries.push(
    { kind: "separator", id: "sep-block-actions" },
    {
      kind: "item",
      id: "copy-block-link",
      label: t("mirrorNode.copyBlockLinkAction"),
      icon: <Link2Icon className="size-3.5" />,
      onSelect: params.onCopyBlockLink,
    },
  );

  if (!isReadOnly) {
    entries.push(
      {
        kind: "item",
        id: "convert-doc",
        label: t("common.contextConvertToDoc"),
        icon: <FileTextIcon className="size-3.5" />,
        onSelect: params.onConvertToDoc,
      },
      {
        kind: "item",
        id: "dispatch-ade",
        label: t("document.dispatchAde"),
        icon: <SendIcon className="size-3.5" />,
        shortcut: "D",
        onSelect: params.onDispatchAde,
      },
      { kind: "separator", id: "sep-danger" },
      {
        kind: "item",
        id: "delete",
        label: t("outline.deleteNode"),
        icon: <TrashIcon className="size-3.5" />,
        variant: "destructive",
        onSelect: params.onDelete,
      },
    );
  }

  return entries;
}
