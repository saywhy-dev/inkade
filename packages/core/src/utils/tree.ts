export interface SubtreeNodeLike<TId extends string = string> {
  readonly id: TId;
  readonly parentNodeId: TId | null;
  readonly deletedAt?: string | null | undefined;
}

export interface CollectSubtreeIdsOptions {
  readonly includeRoot?: boolean | undefined;
  readonly activeOnly?: boolean | undefined;
}

/**
 * Collects node IDs in the subtree rooted at `rootId` using breadth-first traversal.
 */
export function collectSubtreeIds<TId extends string>(
  nodes: Iterable<SubtreeNodeLike<TId>>,
  rootId: TId,
  options: CollectSubtreeIdsOptions = {},
): TId[] {
  const { includeRoot = false, activeOnly = false } = options;
  const childrenByParent = new Map<TId, TId[]>();

  for (const node of nodes) {
    if (activeOnly && node.deletedAt != null) continue;
    if (!node.parentNodeId) continue;
    const list = childrenByParent.get(node.parentNodeId);
    if (list) {
      list.push(node.id);
    } else {
      childrenByParent.set(node.parentNodeId, [node.id]);
    }
  }

  const result: TId[] = includeRoot ? [rootId] : [];
  const visited = new Set<TId>([rootId]);
  const queue: TId[] = [...(childrenByParent.get(rootId) ?? [])];

  // Index cursor instead of `queue.shift()`: shifting is O(n) per removal, which made a wide subtree
  // traversal quadratic in the number of nodes.
  let head = 0;
  while (head < queue.length) {
    const nextId = queue[head];
    head += 1;
    if (!nextId || visited.has(nextId)) continue;
    visited.add(nextId);
    result.push(nextId);
    const children = childrenByParent.get(nextId);
    if (children) {
      queue.push(...children);
    }
  }

  return result;
}
