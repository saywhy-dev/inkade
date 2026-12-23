import {
  buildOutlineBlockDeepLink,
  collectSubtreeIds,
  DAILY_VIEW_MODES,
  type DocumentId,
  type OutlineNode,
  type OutlineNodeId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { ProseMirrorOutlineEditorHandle } from "@inkade/editor";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useState } from "react";
import type { EntityActionSpec } from "../shell/entity-actions.ts";
import { EntityContextMenu } from "../shell/EntityContextMenu.tsx";
import { buildTaskContextMenuEntries } from "../shell/EntityContextMenus.tsx";
import {
  buildDailyOutlineNodeContextMenuEntries,
  type DailyMenuTranslateFn,
} from "./daily-node-context-menu-entries.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

function buildDailyContextEntries(
  node: OutlineNode,
  documentId: DocumentId,
  state: DailyWorkspaceState,
  editorRef: React.RefObject<ProseMirrorOutlineEditorHandle | null>,
  onCopyBlockLink: (nodeId: OutlineNodeId, deepLinkUri?: string) => void,
  t: DailyMenuTranslateFn,
): EntityActionSpec[] {
  const documentTitle = state.dailyDoc?.title ?? state.activeDate;
  const spaceId = state.dailyDoc?.spaceId;

  if (state.viewMode === DAILY_VIEW_MODES.byKey.Tasks) {
    return buildTaskContextMenuEntries(
      {
        completed: node.checked === true,
        isReadOnly: state.isReadOnly,
        disableShortcutHints: true,
        onToggleComplete: () =>
          state.updateNodeMutation.mutate({ nodeId: node.id, patch: { checked: node.checked !== true } }),
        onOpenDetails: () => {
          state.setFocusRootId(node.id);
          state.setViewMode("outline");
        },
        onDispatchAde: () =>
          state.openDispatch({
            target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: documentId },
            ...(spaceId ? { spaceId } : {}),
            title: documentTitle,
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
          target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: documentId },
          ...(spaceId ? { spaceId } : {}),
          title: documentTitle,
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
        const resolved = row?.getAttribute("data-node-id") ?? null;
        setNodeId(resolved ? (resolved as OutlineNodeId) : null);
      }}
    >
      <EntityContextMenu
        align="start"
        alignOffset={10}
        collisionPadding={12}
        items={entries}
        onOpenChange={(next) => {
          if (!next) setNodeId(null);
        }}
        open={node !== null}
        side="bottom"
        sideOffset={8}
      >
        {children}
      </EntityContextMenu>
    </div>
  );
}
