import type { Space, SpaceId } from "@inkade/core";
import type { SpaceContextMenuHandlers } from "../../../features/shell/EntityContextMenus.tsx";
import type { SpaceTreeItem } from "../../../features/shell/space-hierarchy.ts";

export interface SpaceTreeDragState {
  readonly spaceId: string;
  readonly parentId: string | null;
}

export interface SpaceTreeDropTarget {
  readonly spaceId: string;
  readonly position: "before" | "after";
}

export interface SpaceTreeRowCallbacks {
  readonly onToggleExpand: (spaceId: string) => void;
  readonly onSelectSpace: (space: Space) => void;
  readonly onCreateDoc: (space: Space) => void;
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

export interface SpaceTreeRowProps extends SpaceTreeRowCallbacks {
  readonly item: SpaceTreeItem;
  readonly siblings: readonly SpaceTreeItem[];
  readonly depth: number;
  readonly activeSpaceId: SpaceId | null;
  readonly expandedSpaceIds: ReadonlySet<string>;
  readonly spaceDocCountMap: ReadonlyMap<string, number>;
  readonly dragSpaceState: SpaceTreeDragState | null;
  readonly dropTargetSpace: SpaceTreeDropTarget | null;
  readonly isReadOnly: boolean;
  readonly contextHandlers: (space: Space) => SpaceContextMenuHandlers;
}
