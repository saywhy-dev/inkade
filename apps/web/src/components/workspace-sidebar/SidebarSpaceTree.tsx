import type { Space, SpaceId } from "@inkade/core";
import { GlideHighlight } from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import type { NewDocumentNavigationOptions } from "../../features/shell/navigation.ts";
import { useReadOnlyMode } from "../../features/shell/embed-host-bridge.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { buildSpaceHierarchy } from "../../features/shell/space-hierarchy.ts";
import { useSpaceTreeInteraction } from "../../features/shell/space-tree/useSpaceTreeInteraction.ts";
import type { SpaceContextMenuHandlers } from "../../features/shell/EntityContextMenus.tsx";
import { SpaceTreeChildren } from "./space-tree/space-tree-row.tsx";
import { DOCUMENT_KINDS } from "@inkade/core";

export interface SidebarSpaceTreeProps {
  readonly spaces: readonly Space[];
  readonly activeSpaceId: SpaceId | null;
  readonly spaceDocCountMap: ReadonlyMap<string, number>;
  readonly onOpenSpaceDialog: (options: {
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  }) => void;
  readonly onOpenNewDoc: (options?: NewDocumentNavigationOptions) => void;
  readonly onPublishGarden: (space: Space) => void;
  readonly onCloseDrawers: () => void;
  readonly onSelectSpace?: (() => void) | undefined;
}

/**
 * Sidebar space tree with per-node `EntityContextMenu` (Linear space-row parity). Drag reorder,
 * expand/collapse, doc counts, and the hover `•••` menu all share the same entry list, so right-click
 * and hover can never drift apart.
 */
export function SidebarSpaceTree({
  spaces,
  activeSpaceId,
  spaceDocCountMap,
  onOpenSpaceDialog,
  onOpenNewDoc,
  onPublishGarden,
  onCloseDrawers,
  onSelectSpace,
}: SidebarSpaceTreeProps): React.ReactElement {
  const isReadOnly = useReadOnlyMode();
  const openSpaceSchemaDialog = useWorkspaceShellStore((s) => s.openSpaceSchemaDialog);
  const { expandedSpaceIds, dragSpaceState, dropTargetSpace, callbacks } = useSpaceTreeInteraction({
    isReadOnly,
    onSelectSpace: () => onSelectSpace?.(),
    onQuickCreateDoc: (space) => {
      onCloseDrawers();
      onOpenNewDoc({
        spaceId: space.id,
        kind: space.defaultKind === DOCUMENT_KINDS.byKey.Outline ? "outline" : "article",
      });
    },
    onPublishGarden: (space) => {
      onCloseDrawers();
      onPublishGarden(space);
    },
    onOpenSpaceDialog,
  });
  const spaceTree = useMemo(
    () => buildSpaceHierarchy(spaces.filter((space) => space.slug !== "daily" && space.slug !== "inbox")),
    [spaces],
  );

  const contextHandlers = (space: Space): SpaceContextMenuHandlers => ({
    space,
    isReadOnly,
    onCreateDoc: () => {
      onCloseDrawers();
      callbacks.onCreateDoc(space);
    },
    onEditSpace: () => onOpenSpaceDialog({ editingSpace: space }),
    onOpenFieldSchema: () => {
      onCloseDrawers();
      openSpaceSchemaDialog(space.id);
    },
    onPublishGarden: () => {
      onCloseDrawers();
      onPublishGarden(space);
    },
    onArchiveSpace: () => callbacks.onArchiveSpace(space),
  });

  return (
    <GlideHighlight className="flex flex-col gap-0.5" highlightClassName="rounded-md bg-sidebar-accent/75" mode="pointer">
      <SpaceTreeChildren
        activeSpaceId={activeSpaceId}
        contextHandlers={contextHandlers}
        depth={0}
        dragSpaceState={dragSpaceState}
        dropTargetSpace={dropTargetSpace}
        expandedSpaceIds={expandedSpaceIds}
        isReadOnly={isReadOnly}
        items={spaceTree}
        onCreateDoc={callbacks.onCreateDoc}
        onDragEnd={callbacks.onDragEnd}
        onDragLeave={callbacks.onDragLeave}
        onDragOverTarget={callbacks.onDragOverTarget}
        onDragStart={callbacks.onDragStart}
        onDropSibling={callbacks.onDropSibling}
        onSelectSpace={callbacks.onSelectSpace}
        onToggleExpand={callbacks.onToggleExpand}
        spaceDocCountMap={spaceDocCountMap}
      />
    </GlideHighlight>
  );
}
