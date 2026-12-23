"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  CalendarAddIcon,
  ChatPlusIcon,
  CheckSquareIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  ExportIcon,
  Link2Icon,
  ListIndentDecreaseIcon,
  ListIndentIncreaseIcon,
  RepeatIcon,
  SendIcon,
  TargetIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { Fragment, useState } from "react";
import { cn, EditorPopoverSurface, Input, Kbd } from "@inkade/ui";
import type { NodeActionMenuState, OutlineDeferTarget } from "./types.ts";

export interface OutlineNodeActionMenuProps {
  readonly nodeMenu: NodeActionMenuState;
  readonly floatingRef: React.RefObject<HTMLDivElement | null>;
  readonly coords: { readonly x: number; readonly y: number } | null;
  readonly hasDeferHandler: boolean;
  readonly hasMirrorHandler?: boolean | undefined;
  readonly hasDispatchHandler?: boolean | undefined;
  readonly hasPromoteHandler?: boolean | undefined;
  readonly hasChildren?: boolean | undefined;
  readonly collapsed?: boolean | undefined;
  readonly tomorrowPreviewDate: string;
  readonly nextMondayPreviewDate: string;
  readonly onToggleTodo: (itemPos: number, nodeId?: string | null) => void;
  readonly onAddOrFocusNote: (itemPos: number, nodeId?: string | null) => void;
  readonly onToggleCollapse?: ((itemPos: number, nodeId?: string | null) => void) | undefined;
  readonly onIndentNode?: ((itemPos: number, nodeId?: string | null) => void) | undefined;
  readonly onOutdentNode?: ((itemPos: number, nodeId?: string | null) => void) | undefined;
  readonly onDefer: (
    itemPos: number,
    target: OutlineDeferTarget,
    nodeId: string | null,
  ) => void;
  readonly onDispatchToAde: (itemPos: number, nodeId: string | null) => void;
  readonly onPromoteToArticle: (itemPos: number, nodeId: string | null) => void;
  readonly onCreateMirror?: ((itemPos: number, nodeId: string | null) => void) | undefined;
  readonly onCopyBlockLink?: ((itemPos: number, nodeId: string | null) => void) | undefined;
  readonly onZoomIntoNode: (itemPos: number, nodeId: string | null) => void;
  readonly onDeleteNode: (
    itemPos: number,
    nodeId: string | null,
    sourceBindingId: string | null,
  ) => void;
  readonly onClose: () => void;
}

type NodeActionGroup = "edit" | "defer" | "workflow" | "danger";

interface NodeActionDescriptor {
  readonly id: string;
  readonly group: NodeActionGroup;
  readonly label: string;
  readonly keywords: string;
  readonly icon: React.ReactNode;
  readonly shortcut?: string | undefined;
  readonly rightText?: string | undefined;
  readonly tone?: "default" | "destructive" | undefined;
  readonly visible: boolean;
  readonly execute: (target: NodeActionMenuState) => void;
}

function buildNodeActionDescriptors(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly collapsed: boolean;
  readonly hasChildren: boolean;
  readonly hasDeferHandler: boolean;
  readonly hasMirrorHandler: boolean;
  readonly hasDispatchHandler: boolean;
  readonly hasPromoteHandler: boolean;
  readonly tomorrowPreviewDate: string;
  readonly nextMondayPreviewDate: string;
  readonly onToggleTodo: OutlineNodeActionMenuProps["onToggleTodo"];
  readonly onAddOrFocusNote: OutlineNodeActionMenuProps["onAddOrFocusNote"];
  readonly onToggleCollapse: OutlineNodeActionMenuProps["onToggleCollapse"];
  readonly onIndentNode: OutlineNodeActionMenuProps["onIndentNode"];
  readonly onOutdentNode: OutlineNodeActionMenuProps["onOutdentNode"];
  readonly onDefer: OutlineNodeActionMenuProps["onDefer"];
  readonly onDispatchToAde: OutlineNodeActionMenuProps["onDispatchToAde"];
  readonly onPromoteToArticle: OutlineNodeActionMenuProps["onPromoteToArticle"];
  readonly onCreateMirror: OutlineNodeActionMenuProps["onCreateMirror"];
  readonly onCopyBlockLink: OutlineNodeActionMenuProps["onCopyBlockLink"];
  readonly onZoomIntoNode: OutlineNodeActionMenuProps["onZoomIntoNode"];
  readonly onDeleteNode: OutlineNodeActionMenuProps["onDeleteNode"];
}): readonly NodeActionDescriptor[] {
  const {
    t,
    collapsed,
    hasChildren,
    hasDeferHandler,
    hasMirrorHandler,
    hasDispatchHandler,
    hasPromoteHandler,
    tomorrowPreviewDate,
    nextMondayPreviewDate,
    onToggleTodo,
    onAddOrFocusNote,
    onToggleCollapse,
    onIndentNode,
    onOutdentNode,
    onDefer,
    onDispatchToAde,
    onPromoteToArticle,
    onCreateMirror,
    onCopyBlockLink,
    onZoomIntoNode,
    onDeleteNode,
  } = params;
  return [
    {
      id: "toggle-todo",
      group: "edit",
      label: t("outline.toggleTodo"),
      keywords: "todo check task 待办",
      icon: <CheckSquareIcon className="size-3.5 text-muted-foreground" />,
      shortcut: "⌘↵",
      visible: true,
      execute: (target) => onToggleTodo(target.itemPos, target.nodeId),
    },
    {
      id: "add-note",
      group: "edit",
      label: t("outline.addNote"),
      keywords: "note comment 备注",
      icon: <ChatPlusIcon className="size-3.5 text-muted-foreground" />,
      shortcut: "⇧↵",
      visible: true,
      execute: (target) => onAddOrFocusNote(target.itemPos, target.nodeId),
    },
    {
      id: "toggle-collapse",
      group: "edit",
      label: collapsed ? t("outline.expandSubtree") : t("outline.collapseSubtree"),
      keywords: "collapse expand 折叠 展开",
      icon: collapsed ? (
        <ChevronsUpDownIcon className="size-3.5 text-muted-foreground" />
      ) : (
        <ChevronsDownUpIcon className="size-3.5 text-muted-foreground" />
      ),
      visible: Boolean(hasChildren && onToggleCollapse),
      execute: (target) => onToggleCollapse?.(target.itemPos, target.nodeId),
    },
    {
      id: "indent",
      group: "edit",
      label: t("outline.indent"),
      keywords: "indent tab 缩进",
      icon: <ListIndentIncreaseIcon className="size-3.5 text-muted-foreground" />,
      shortcut: "⇥",
      visible: Boolean(onIndentNode),
      execute: (target) => onIndentNode?.(target.itemPos, target.nodeId),
    },
    {
      id: "outdent",
      group: "edit",
      label: t("outline.outdent"),
      keywords: "outdent dedent 减少缩进 取消缩进",
      icon: <ListIndentDecreaseIcon className="size-3.5 text-muted-foreground" />,
      shortcut: "⇧⇥",
      visible: Boolean(onOutdentNode),
      execute: (target) => onOutdentNode?.(target.itemPos, target.nodeId),
    },
    {
      id: "defer-tomorrow",
      group: "defer",
      label: t("outline.deferTomorrow"),
      keywords: "defer tomorrow 明天 推迟",
      icon: <CalendarAddIcon className="size-3.5 text-warning-text" />,
      rightText: tomorrowPreviewDate,
      visible: hasDeferHandler,
      execute: (target) => onDefer(target.itemPos, "tomorrow", target.nodeId),
    },
    {
      id: "defer-next-monday",
      group: "defer",
      label: t("outline.deferNextMonday"),
      keywords: "defer monday 下周一 推迟",
      icon: <CalendarAddIcon className="size-3.5 text-primary" />,
      rightText: nextMondayPreviewDate,
      visible: hasDeferHandler,
      execute: (target) => onDefer(target.itemPos, "next_monday", target.nodeId),
    },
    {
      id: "dispatch",
      group: "workflow",
      label: t("outline.dispatchNode"),
      keywords: "ade dispatch agent 派单",
      icon: <SendIcon className="size-3.5 text-muted-foreground" />,
      visible: hasDispatchHandler,
      execute: (target) => onDispatchToAde(target.itemPos, target.nodeId),
    },
    {
      id: "promote",
      group: "workflow",
      label: t("outline.promoteToArticle"),
      keywords: "promote article extract 升格",
      icon: <ExportIcon className="size-3.5 text-muted-foreground" />,
      visible: hasPromoteHandler,
      execute: (target) => onPromoteToArticle(target.itemPos, target.nodeId),
    },
    {
      id: "zoom",
      group: "workflow",
      label: t("outline.zoomIntoNode"),
      keywords: "zoom focus 聚焦",
      icon: <TargetIcon className="size-3.5 text-muted-foreground" />,
      visible: true,
      execute: (target) => onZoomIntoNode(target.itemPos, target.nodeId),
    },
    {
      id: "mirror",
      group: "workflow",
      label: t("mirrorNode.createMirrorAction"),
      keywords: "mirror reference 镜像 引用",
      icon: <RepeatIcon className="size-3.5 text-info-text" />,
      visible: Boolean(hasMirrorHandler && onCreateMirror),
      execute: (target) => onCreateMirror?.(target.itemPos, target.nodeId),
    },
    {
      id: "copy-link",
      group: "workflow",
      label: t("mirrorNode.copyBlockLinkAction"),
      keywords: "copy link 链接 复制",
      icon: <Link2Icon className="size-3.5 text-muted-foreground" />,
      visible: Boolean(onCopyBlockLink),
      execute: (target) => onCopyBlockLink?.(target.itemPos, target.nodeId),
    },
    {
      id: "delete",
      group: "danger",
      label: t("outline.deleteNode"),
      keywords: "delete remove 删除",
      icon: <TrashIcon className="size-3.5" />,
      tone: "destructive",
      visible: true,
      execute: (target) => onDeleteNode(target.itemPos, target.nodeId, target.sourceBindingId),
    },
  ];
}

export function OutlineNodeActionMenu({
  nodeMenu,
  floatingRef,
  coords,
  hasDeferHandler,
  hasMirrorHandler = false,
  hasDispatchHandler = false,
  hasPromoteHandler = false,
  hasChildren = false,
  collapsed = false,
  tomorrowPreviewDate,
  nextMondayPreviewDate,
  onToggleTodo,
  onAddOrFocusNote,
  onToggleCollapse,
  onIndentNode,
  onOutdentNode,
  onDefer,
  onDispatchToAde,
  onPromoteToArticle,
  onCreateMirror,
  onCopyBlockLink,
  onZoomIntoNode,
  onDeleteNode,
  onClose,
}: OutlineNodeActionMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [filterQuery, setFilterQuery] = useState("");
  const normalizedFilter = filterQuery.trim().toLowerCase();

  const descriptors = buildNodeActionDescriptors({
    t,
    collapsed,
    hasChildren,
    hasDeferHandler,
    hasMirrorHandler,
    hasDispatchHandler,
    hasPromoteHandler,
    tomorrowPreviewDate,
    nextMondayPreviewDate,
    onToggleTodo,
    onAddOrFocusNote,
    onToggleCollapse,
    onIndentNode,
    onOutdentNode,
    onDefer,
    onDispatchToAde,
    onPromoteToArticle,
    onCreateMirror,
    onCopyBlockLink,
    onZoomIntoNode,
    onDeleteNode,
  });

  const visibleActions = descriptors.filter(
    (action) =>
      action.visible &&
      (!normalizedFilter ||
        action.label.toLowerCase().includes(normalizedFilter) ||
        action.keywords.toLowerCase().includes(normalizedFilter)),
  );

  return (
    <EditorPopoverSurface
      className="fixed w-60"
      data-inkade-node-menu="true"
      density="menu"
      role="menu"
      style={
        coords
          ? { left: `${coords.x}px`, top: `${coords.y}px`, visibility: "visible" }
          : { left: "-9999px", top: "-9999px", visibility: "hidden" }
      }
      surfaceRef={floatingRef}
    >
      <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
        {t("outline.nodeActionsTitle")}
      </div>

      <div className="px-1.5 pb-1.5">
        <Input
          className="h-7 text-xs"
          onChange={(e) => setFilterQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") e.stopPropagation();
          }}
          placeholder={t("editor.filterActionsPlaceholder")}
          size="sm"
          value={filterQuery}
        />
      </div>

      {visibleActions.length === 0 ? (
        <div className="px-2 py-2 text-xs text-muted-foreground">
          {t("editor.noMatchingActions")}
        </div>
      ) : (
        visibleActions.map((action, idx) => {
          const prevGroup = idx > 0 ? visibleActions[idx - 1]?.group : undefined;
          const showGroupDivider = prevGroup !== undefined && prevGroup !== action.group;
          return (
            <Fragment key={action.id}>
              {showGroupDivider && (
                <>
                  <div aria-hidden="true" className="my-1 h-px bg-border/70" />
                  {action.group === "defer" && (
                    <div className="px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {t("outline.deferMenuTitle")}
                    </div>
                  )}
                </>
              )}
              <button
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors",
                  action.tone === "destructive"
                    ? "text-destructive-text hover:bg-destructive/12"
                    : "text-foreground hover:bg-accent",
                )}
                onClick={() => {
                  const target = nodeMenu;
                  onClose();
                  action.execute(target);
                }}
                role="menuitem"
                type="button"
              >
                <span className="flex items-center gap-2">
                  {action.icon}
                  <span>{action.label}</span>
                </span>
                {action.shortcut && <Kbd className="text-[10px]">{action.shortcut}</Kbd>}
                {action.rightText && (
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {action.rightText}
                  </span>
                )}
              </button>
            </Fragment>
          );
        })
      )}
    </EditorPopoverSurface>
  );
}
