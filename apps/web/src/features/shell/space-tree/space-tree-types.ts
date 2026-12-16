import type { Space, SpaceId } from "@inkade/core";
import type { SpaceTreeItem } from "../space-hierarchy.ts";

/**
 * Pure contracts shared by the sidebar space tree and its interaction hook. The legacy
 * `SpaceTreeBranch` component was replaced by `SidebarSpaceTree`; only these types remain.
 */
export interface DragSpaceState {
  readonly spaceId: string;
  readonly parentId: string | null;
}

export interface DropTargetSpace {
  readonly spaceId: string;
  readonly position: "before" | "after";
}

export interface SpaceTreeRowCallbacks {
  readonly onToggleExpand: (spaceId: string) => void;
  readonly onSelectSpace: (space: Space) => void;
  readonly onCreateDoc: (space: Space) => void;
  readonly onOpenSpaceDialog: (options: {
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  }) => void;
  readonly onPublishGarden?: ((space: Space) => void) | undefined;
  readonly onArchiveSpace: (space: Space) => void;
  readonly onDragStart: (space: Space) => void;
  readonly onDragEnd: () => void;
  readonly onDragLeave: (spaceId: string) => void;
  readonly onDragOverTarget: (spaceId: string, position: "before" | "after") => void;
  readonly onDropSibling: (
    siblings: readonly SpaceTreeItem[],
    draggedId: string,
    targetId: string,
    position: "before" | "after",
  ) => void;
}
