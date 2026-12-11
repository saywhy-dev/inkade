import {
  buildOutlineBlockDeepLink,
  collectSubtreeIds,
  type DocumentId,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import type { ProseMirrorOutlineEditorHandle } from "@inkade/editor";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubPopup,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  Kbd,
} from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import type { EntityContextMenuEntry } from "../shell/EntityContextMenu.tsx";
import {
  buildTaskContextMenuEntries,
  type TaskSchedulePresetId,
} from "../shell/EntityContextMenus.tsx";
import {
  buildDailyOutlineNodeContextMenuEntries,
  type DailyMenuTranslateFn,
} from "./daily-node-context-menu-entries.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

function applyTaskSchedulePreset(
  state: DailyWorkspaceState,
  targetNode: OutlineNode,
  preset: TaskSchedulePresetId,
): void {
  if (preset === "anytime") {
    state.updateTaskScheduleMutation.mutate({
      nodeId: targetNode.id,
      patch: { scheduledDate: null, scheduledSlot: null },
    });
    return;
  }
  const targetDate =
    preset === "tomorrow" ? computeDeferTargetDate(state.activeDate, "tomorrow") : state.activeDate;
  state.updateTaskScheduleMutation.mutate({
    nodeId: targetNode.id,
    patch: {
      scheduledDate: targetDate,
      ...(preset === "tonight" ? { scheduledSlot: "evening" } : {}),
    },
  });
}

function buildDailyContextEntries(
  node: OutlineNode,
  documentId: DocumentId,
  state: DailyWorkspaceState,
  editorRef: React.RefObject<ProseMirrorOutlineEditorHandle | null>,
  onCopyBlockLink: (nodeId: OutlineNodeId, deepLinkUri?: string) => void,
  t: DailyMenuTranslateFn,
): EntityContextMenuEntry[] {
  const documentTitle = state.dailyDoc?.title ?? state.activeDate;
  if (state.viewMode !== "outline") {
    return buildTaskContextMenuEntries(
      {
        completed: node.checked === true,
        isReadOnly: state.isReadOnly,
        onToggleComplete: () =>
          state.updateNodeMutation.mutate({ nodeId: node.id, patch: { checked: node.checked !== true } }),
        onOpenDetails: () => {
          state.setFocusRootId(node.id);
          state.setViewMode("outline");
        },
        onSchedulePreset: (preset) => applyTaskSchedulePreset(state, node, preset),
        onSetPriority: (priority) =>
          state.updateTaskScheduleMutation.mutate({ nodeId: node.id, patch: { priority } }),
        onDispatchAde: () =>
          state.openDispatch({
            documentId,
            documentTitle,
            nodeId: node.id,
            excerpt: node.contentText || node.contentMarkdown,
          }),
        onDelete: () => state.deleteNodeMutation.mutate(node.id),
      },
      t,
    );
  }
  return buildDailyOutlineNodeContextMenuEntries(
    {
      node,
      activeNodes: state.activeNodes,
      focusRootId: state.focusRootId,
      isReadOnly: state.isReadOnly,
      onToggleComplete: () =>
        state.updateNodeMutation.mutate({ nodeId: node.id, patch: { checked: node.checked !== true } }),
      onConvertToTodo: () => {
        if (!editorRef.current?.toggleTodoById(node.id)) {
          state.updateNodeMutation.mutate({ nodeId: node.id, patch: { checked: false } });
        }
      },
      onOpenDetails: () => state.setFocusRootId(node.id),
      onZoomIn: () => state.setFocusRootId(node.id),
      onToggleCollapse: () => {
        if (!editorRef.current?.toggleCollapseById(node.id)) {
          state.updateNodeMutation.mutate({ nodeId: node.id, patch: { collapsed: !node.collapsed } });
        }
      },
      onIndent: () => {
        editorRef.current?.indentNodeById(node.id);
      },
      onOutdent: () => {
        editorRef.current?.outdentNodeById(node.id);
      },
      onSchedulePreset: (preset) => applyTaskSchedulePreset(state, node, preset),
      onSetPriority: (priority) =>
        state.updateTaskScheduleMutation.mutate({ nodeId: node.id, patch: { priority } }),
      onCopyBlockLink: () => onCopyBlockLink(node.id, buildOutlineBlockDeepLink(documentId, node.id)),
      onConvertToDoc: () => {
        const subtreeIds = new Set(collectSubtreeIds(state.activeNodes, node.id, { activeOnly: true }));
        void state.promoteOutlineNode({
          documentId,
          rootNode: node,
          subtree: state.activeNodes.filter((entry) => subtreeIds.has(entry.id)),
        });
      },
      onDispatchAde: () =>
        state.openDispatch({
          documentId,
          documentTitle,
          nodeId: node.id,
          excerpt: node.contentText || node.contentMarkdown,
        }),
      onDelete: () => {
        if (!editorRef.current?.deleteNodeById(node.id)) {
          state.deleteNodeMutation.mutate(node.id);
        }
      },
    },
    t,
  );
}

function renderDailyMenuEntries(entries: readonly EntityContextMenuEntry[]): React.ReactNode {
  return entries.map((entry) => {
    if (entry.kind === "separator") return <ContextMenuSeparator key={entry.id} />;
    if (entry.kind === "sub") {
      if (entry.items.length === 0) return null;
      return (
        <ContextMenuSub key={entry.id}>
          <ContextMenuSubTrigger {...(entry.disabled ? { disabled: true } : {})}>
            {entry.icon}
            <span>{entry.label}</span>
          </ContextMenuSubTrigger>
          <ContextMenuSubPopup>{renderDailyMenuEntries(entry.items)}</ContextMenuSubPopup>
        </ContextMenuSub>
      );
    }
    return (
      <ContextMenuItem
        {...(entry.disabled ? { disabled: true } : {})}
        className={entry.variant === "destructive" ? "text-destructive-text focus:text-destructive-text" : undefined}
        key={entry.id}
        onClick={entry.onSelect}
      >
        {entry.icon}
        <span className="flex-1 truncate">{entry.label}</span>
        {entry.shortcut ? (
          <ContextMenuShortcut>
            <Kbd>{entry.shortcut}</Kbd>
          </ContextMenuShortcut>
        ) : null}
      </ContextMenuItem>
    );
  });
}

export function DailyNodeContextMenu({
  state,
  editorRef,
  onCopyBlockLink,
  children,
}: {
  readonly state: DailyWorkspaceState;
  readonly editorRef: React.RefObject<ProseMirrorOutlineEditorHandle | null>;
  readonly onCopyBlockLink: (nodeId: OutlineNodeId, deepLinkUri?: string) => void;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [nodeId, setNodeId] = useState<OutlineNodeId | null>(null);
  const node = nodeId ? (state.nodes.find((entry) => entry.id === nodeId) ?? null) : null;
  const documentId = state.dailyDoc?.id ?? node?.documentId ?? null;
  const entries =
    node && documentId ? buildDailyContextEntries(node, documentId, state, editorRef, onCopyBlockLink, t) : [];

  return (
    <div
      className="contents"
      onContextMenuCapture={(event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest("[data-outline-handle], .inkade-bullet-halo")) return;
        const row = target.closest("[data-node-id]");
        const resolved = row?.getAttribute("data-node-id") ?? state.focusRootId ?? null;
        setNodeId(resolved ? (resolved as OutlineNodeId) : null);
      }}
    >
      <ContextMenu
        onOpenChange={(next) => {
          if (!next) setNodeId(null);
        }}
        open={node !== null}
      >
        <ContextMenuTrigger className="contents">{children}</ContextMenuTrigger>
        <ContextMenuPopup
          align="start"
          alignOffset={10}
          className="min-w-52"
          collisionPadding={12}
          side="bottom"
          sideOffset={8}
        >
          {renderDailyMenuEntries(entries)}
        </ContextMenuPopup>
      </ContextMenu>
    </div>
  );
}
