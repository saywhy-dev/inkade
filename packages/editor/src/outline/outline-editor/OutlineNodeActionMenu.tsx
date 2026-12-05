"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { CalendarAddIcon } from "@solar-icons/react/linear/calendar-add";
import { ChatSquarePlusIcon } from "@solar-icons/react/linear/chat-square-plus";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { ExportIcon } from "@solar-icons/react/linear/export";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { RepeatIcon } from "@solar-icons/react/linear/repeat";
import { TargetIcon } from "@solar-icons/react/linear/target";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useState } from "react";
import { EditorPopoverSurface, Input, Kbd } from "@inkade/ui";
import type { NodeActionMenuState, OutlineDeferTarget } from "./types.ts";

export interface OutlineNodeActionMenuProps {
  readonly nodeMenu: NodeActionMenuState;
  readonly floatingRef: React.RefObject<HTMLDivElement | null>;
  readonly coords: { readonly x: number; readonly y: number } | null;
  readonly hasDeferHandler: boolean;
  readonly hasMirrorHandler?: boolean | undefined;
  readonly tomorrowPreviewDate: string;
  readonly nextMondayPreviewDate: string;
  readonly onToggleTodo: (itemPos: number, nodeId?: string | null) => void;
  readonly onAddOrFocusNote: (itemPos: number, nodeId?: string | null) => void;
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

export function OutlineNodeActionMenu({
  nodeMenu,
  floatingRef,
  coords,
  hasDeferHandler,
  hasMirrorHandler = false,
  tomorrowPreviewDate,
  nextMondayPreviewDate,
  onToggleTodo,
  onAddOrFocusNote,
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
  const matchesAction = (label: string, keywords: string): boolean =>
    !normalizedFilter ||
    label.toLowerCase().includes(normalizedFilter) ||
    keywords.toLowerCase().includes(normalizedFilter);

  const showTodo = matchesAction(t("outline.toggleTodo"), "todo check task 待办");
  const showNote = matchesAction(t("outline.addNote"), "note comment 备注");
  const showDeferTomorrow =
    hasDeferHandler && matchesAction(t("outline.deferTomorrow"), "defer tomorrow 明天 推迟");
  const showDeferNextWeek =
    hasDeferHandler && matchesAction(t("outline.deferNextMonday"), "defer monday 下周一 推迟");
  const showDispatch = matchesAction(t("outline.dispatchNode"), "ade dispatch agent 派发");
  const showPromote = matchesAction(t("outline.promoteToArticle"), "promote article extract 升格");
  const showZoom = matchesAction(t("outline.zoomIntoNode"), "zoom focus 聚焦");
  const showMirror =
    Boolean(hasMirrorHandler && onCreateMirror) &&
    matchesAction(t("mirrorNode.createMirrorAction"), "mirror reference 镜像 引用");
  const showCopyLink =
    Boolean(onCopyBlockLink) &&
    matchesAction(t("mirrorNode.copyBlockLinkAction"), "copy link 链接 复制");
  const showDelete = matchesAction(t("outline.deleteNode"), "delete remove 删除");

  const hasVisibleAction =
    showTodo ||
    showNote ||
    showDeferTomorrow ||
    showDeferNextWeek ||
    showDispatch ||
    showPromote ||
    showZoom ||
    showMirror ||
    showCopyLink ||
    showDelete;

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

      {!hasVisibleAction ? (
        <div className="px-2 py-2 text-xs text-muted-foreground">
          {t("editor.noMatchingActions")}
        </div>
      ) : (
        <>
          {showTodo && (
            <button
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              onClick={() => {
                const target = nodeMenu;
                onClose();
                onToggleTodo(target.itemPos, target.nodeId);
              }}
              role="menuitem"
              type="button"
            >
              <span className="flex items-center gap-2">
                <CheckSquareIcon className="size-3.5 text-muted-foreground" />
                <span>{t("outline.toggleTodo")}</span>
              </span>
              <Kbd className="text-[10px]">⌘↵</Kbd>
            </button>
          )}

          {showNote && (
            <button
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              onClick={() => {
                const target = nodeMenu;
                onClose();
                onAddOrFocusNote(target.itemPos, target.nodeId);
              }}
              role="menuitem"
              type="button"
            >
              <span className="flex items-center gap-2">
                <ChatSquarePlusIcon className="size-3.5 text-muted-foreground" />
                <span>{t("outline.addNote")}</span>
              </span>
              <Kbd className="text-[10px]">⇧↵</Kbd>
            </button>
          )}

          {(showDeferTomorrow || showDeferNextWeek) && (
            <>
              <div aria-hidden="true" className="my-1 h-px bg-border/70" />
              <div className="px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                {t("outline.deferMenuTitle")}
              </div>
              {showDeferTomorrow && (
                <button
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
                  onClick={() => {
                    const target = nodeMenu;
                    onClose();
                    onDefer(target.itemPos, "tomorrow", target.nodeId);
                  }}
                  role="menuitem"
                  type="button"
                >
                  <span className="flex items-center gap-2">
                    <CalendarAddIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
                    <span>{t("outline.deferTomorrow")}</span>
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {tomorrowPreviewDate}
                  </span>
                </button>
              )}
              {showDeferNextWeek && (
                <button
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
                  onClick={() => {
                    const target = nodeMenu;
                    onClose();
                    onDefer(target.itemPos, "next_monday", target.nodeId);
                  }}
                  role="menuitem"
                  type="button"
                >
                  <span className="flex items-center gap-2">
                    <CalendarAddIcon className="size-3.5 text-primary" />
                    <span>{t("outline.deferNextMonday")}</span>
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {nextMondayPreviewDate}
                  </span>
                </button>
              )}
            </>
          )}

          {(showDispatch || showPromote || showZoom || showMirror || showCopyLink) && (
            <div aria-hidden="true" className="my-1 h-px bg-border/70" />
          )}

          {showDispatch && (
            <button
              className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              onClick={() => {
                const target = nodeMenu;
                onClose();
                onDispatchToAde(target.itemPos, target.nodeId);
              }}
              role="menuitem"
              type="button"
            >
              <PlaneIcon className="size-3.5 text-muted-foreground" />
              <span>{t("outline.dispatchNode")}</span>
            </button>
          )}

          {showPromote && (
            <button
              className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              onClick={() => {
                const target = nodeMenu;
                onClose();
                onPromoteToArticle(target.itemPos, target.nodeId);
              }}
              role="menuitem"
              type="button"
            >
              <ExportIcon className="size-3.5 text-muted-foreground" />
              <span>{t("outline.promoteToArticle")}</span>
            </button>
          )}

          {showZoom && (
            <button
              className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              onClick={() => {
                const target = nodeMenu;
                onClose();
                onZoomIntoNode(target.itemPos, target.nodeId);
              }}
              role="menuitem"
              type="button"
            >
              <TargetIcon className="size-3.5 text-muted-foreground" />
              <span>{t("outline.zoomIntoNode")}</span>
            </button>
          )}

          {showMirror && onCreateMirror && (
            <button
              className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              onClick={() => {
                const target = nodeMenu;
                onClose();
                onCreateMirror(target.itemPos, target.nodeId);
              }}
              role="menuitem"
              type="button"
            >
              <RepeatIcon className="size-3.5 text-teal-600 dark:text-teal-400" />
              <span>{t("mirrorNode.createMirrorAction")}</span>
            </button>
          )}

          {showCopyLink && onCopyBlockLink && (
            <button
              className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              onClick={() => {
                const target = nodeMenu;
                onClose();
                onCopyBlockLink(target.itemPos, target.nodeId);
              }}
              role="menuitem"
              type="button"
            >
              <LinkMinimalistic2Icon className="size-3.5 text-muted-foreground" />
              <span>{t("mirrorNode.copyBlockLinkAction")}</span>
            </button>
          )}

          {showDelete && (
            <>
              <div aria-hidden="true" className="my-1 h-px bg-border/70" />
              <button
                className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs text-destructive-text transition-colors hover:bg-destructive/12"
                onClick={() => {
                  const target = nodeMenu;
                  onClose();
                  onDeleteNode(target.itemPos, target.nodeId, target.sourceBindingId);
                }}
                role="menuitem"
                type="button"
              >
                <TrashBinMinimalisticIcon className="size-3.5" />
                <span>{t("outline.deleteNode")}</span>
              </button>
            </>
          )}
        </>
      )}
    </EditorPopoverSurface>
  );
}
