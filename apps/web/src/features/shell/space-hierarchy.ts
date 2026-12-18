import type { Space } from "@inkade/core";

export interface SpaceTreeItem {
  readonly space: Space;
  readonly children: readonly SpaceTreeItem[];
}

export interface FlatSpaceOption {
  readonly space: Space;
  readonly depth: number;
  readonly pathLabel: string;
}

export function buildSpaceHierarchy(
  spaces: readonly Space[],
  options: { readonly includeArchived?: boolean | undefined } = {},
): SpaceTreeItem[] {
  const pool = options.includeArchived
    ? spaces
    : spaces.filter((s) => s.archivedAt === null);
  const poolIds = new Set(pool.map((s) => s.id));
  const byParent = new Map<string | null, Space[]>();

  for (const space of pool) {
    const parentKey = space.parentId && poolIds.has(space.parentId) ? space.parentId : null;
    const list = byParent.get(parentKey);
    if (list) list.push(space);
    else byParent.set(parentKey, [space]);
  }

  for (const list of byParent.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  const visited = new Set<string>();
  function build(parentId: string | null): SpaceTreeItem[] {
    const list = byParent.get(parentId) ?? [];
    const items: SpaceTreeItem[] = [];
    for (const s of list) {
      if (visited.has(s.id)) continue;
      visited.add(s.id);
      items.push({ space: s, children: build(s.id) });
    }
    return items;
  }

  return build(null);
}

export function flattenSpaceHierarchy(
  spaces: readonly Space[],
  options: {
    readonly includeArchived?: boolean | undefined;
    readonly separator?: string | undefined;
  } = {},
): readonly FlatSpaceOption[] {
  const separator = options.separator ?? " / ";
  const tree = buildSpaceHierarchy(spaces, { includeArchived: options.includeArchived });
  const result: FlatSpaceOption[] = [];

  function visit(nodes: readonly SpaceTreeItem[], depth: number, ancestorNames: readonly string[]): void {
    for (const node of nodes) {
      const nextPath = [...ancestorNames, node.space.name];
      result.push({
        space: node.space,
        depth,
        pathLabel: nextPath.join(separator),
      });
      visit(node.children, depth + 1, nextPath);
    }
  }

  visit(tree, 0, []);
  return result;
}

/**
 * Resolves the ancestor chain from root Space down to `targetSpaceId` inclusive,
 * guarding against cyclic parent pointers.
 */
export function resolveSpaceParentChain(
  spaces: readonly Space[],
  targetSpaceId: string | null | undefined,
): readonly Space[] {
  if (!targetSpaceId) return [];
  const byId = new Map<string, Space>();
  for (const space of spaces) {
    byId.set(space.id, space);
  }
  const chain: Space[] = [];
  const visited = new Set<string>();
  let cursorId: string | null = targetSpaceId;
  while (cursorId && !visited.has(cursorId)) {
    visited.add(cursorId);
    const space = byId.get(cursorId);
    if (!space) break;
    chain.push(space);
    cursorId = space.parentId ?? null;
  }
  chain.reverse();
  return chain;
}
