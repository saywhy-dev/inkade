import type { SpaceId } from "@inkade/core";
import type { SpaceTreeItem } from "../space-hierarchy.ts";

export interface SpaceSortUpdate {
  readonly id: SpaceId;
  readonly sortOrder: number;
}

export interface SiblingSpaceReorderPlan {
  readonly updates: readonly SpaceSortUpdate[];
  readonly orderMap: ReadonlyMap<SpaceId, number>;
}

/**
 * Computes minimal sibling `sortOrder` patches and an optimistic lookup map for drag-reorder.
 */
export function computeSiblingSpaceReorder(
  siblings: readonly SpaceTreeItem[],
  draggedId: string,
  targetId: string,
  position: "before" | "after",
): SiblingSpaceReorderPlan | null {
  if (draggedId === targetId) return null;
  const siblingSpaces = siblings.map((item) => item.space);
  const draggedIndex = siblingSpaces.findIndex((s) => s.id === draggedId);
  const targetIndex = siblingSpaces.findIndex((s) => s.id === targetId);
  if (draggedIndex === -1 || targetIndex === -1) return null;

  const reordered = [...siblingSpaces];
  const [moved] = reordered.splice(draggedIndex, 1);
  if (!moved) return null;
  const insertBase = reordered.findIndex((s) => s.id === targetId);
  if (insertBase === -1) return null;
  reordered.splice(position === "before" ? insertBase : insertBase + 1, 0, moved);

  const updates = reordered
    .map((s, idx) => ({ id: s.id, sortOrder: idx * 10, prevOrder: s.sortOrder }))
    .filter((entry) => entry.sortOrder !== entry.prevOrder)
    .map(({ id, sortOrder }) => ({ id, sortOrder }));
  if (updates.length === 0) return null;

  const orderMap = new Map<SpaceId, number>(reordered.map((s, idx) => [s.id, idx * 10]));
  return { updates, orderMap };
}
