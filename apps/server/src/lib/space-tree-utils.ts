import type { Space, SpaceId } from "@inkade/core";

/**
 * Builds canonical slash-delimited Space slug paths (e.g. `research/01-board`).
 */
export function buildSpacePathIndex(spaces: readonly Space[]): Map<SpaceId, string> {
  const byId = new Map<SpaceId, Space>(spaces.map((space) => [space.id, space]));
  const memo = new Map<SpaceId, string>();

  const resolvePath = (id: SpaceId, seen = new Set<SpaceId>()): string => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    const space = byId.get(id);
    if (!space) return "";
    if (seen.has(id)) return space.slug;
    seen.add(id);
    const parentPath =
      space.parentId && byId.has(space.parentId) ? resolvePath(space.parentId, seen) : "";
    const full = parentPath ? `${parentPath}/${space.slug}` : space.slug;
    memo.set(id, full);
    return full;
  };

  for (const space of spaces) {
    resolvePath(space.id);
  }
  return memo;
}

/**
 * Collects a space (or list of spaces) and all descendant space IDs via BFS.
 */
export function collectSpaceSubtreeIds(
  rootIds: SpaceId | readonly SpaceId[],
  allSpaces: readonly Space[],
  options?: { readonly excludeArchived?: boolean | undefined },
): Set<SpaceId> {
  const roots = Array.isArray(rootIds) ? rootIds : [rootIds];
  const childrenByParent = new Map<SpaceId, SpaceId[]>();
  for (const space of allSpaces) {
    if (options?.excludeArchived && space.archivedAt !== null) continue;
    if (!space.parentId) continue;
    const list = childrenByParent.get(space.parentId);
    if (list) list.push(space.id);
    else childrenByParent.set(space.parentId, [space.id]);
  }

  const visited = new Set<SpaceId>(roots);
  const queue: SpaceId[] = [...visited];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      queue.push(childId);
    }
  }
  return visited;
}
