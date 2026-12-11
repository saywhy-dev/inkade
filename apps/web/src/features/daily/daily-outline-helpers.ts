import {
  asOutlineNodeId,
  compareOrderKeys,
  type AdeThreadBinding,
  type CreateOutlineNodeInput,
  createOrderKeyBetween,
  type OutlineNode,
  type OutlineNodeId,
  type UpdateOutlineNodeInput,
} from "@inkade/core";

export function buildOptimisticNode(
  vars: CreateOutlineNodeInput,
  siblings: readonly OutlineNode[],
): OutlineNode {
  const sorted = siblings
    .filter((n) => n.deletedAt === null && n.parentNodeId === (vars.parentNodeId ?? null))
    .sort((a, b) => (a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0));
  const afterNode = vars.afterNodeId ? (sorted.find((s) => s.id === vars.afterNodeId) ?? null) : null;
  const beforeNode = vars.beforeNodeId ? (sorted.find((s) => s.id === vars.beforeNodeId) ?? null) : null;
  const now = new Date().toISOString();
  return {
    id: asOutlineNodeId(`temp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
    documentId: vars.documentId,
    parentNodeId: vars.parentNodeId ?? null,
    orderKey:
      vars.orderKey ?? createOrderKeyBetween(afterNode?.orderKey ?? null, beforeNode?.orderKey ?? null),
    contentMarkdown: vars.contentMarkdown,
    contentText: vars.contentMarkdown,
    checked: vars.checked ?? null,
    collapsed: vars.collapsed ?? false,
    authorType: vars.authorType ?? "human",
    authorId: null,
    sourceBindingId: vars.sourceBindingId ?? null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

export function applyOptimisticNodePatch(node: OutlineNode, patch: UpdateOutlineNodeInput): OutlineNode {
  return {
    ...node,
    ...(patch.contentMarkdown !== undefined
      ? { contentMarkdown: patch.contentMarkdown, contentText: patch.contentMarkdown }
      : {}),
    ...(patch.checked !== undefined ? { checked: patch.checked } : {}),
    ...(patch.collapsed !== undefined ? { collapsed: patch.collapsed } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
    ...(patch.scheduledSlot !== undefined ? { scheduledSlot: patch.scheduledSlot } : {}),
    ...(patch.durationMin !== undefined ? { durationMin: patch.durationMin } : {}),
    ...(patch.recurrenceRule !== undefined ? { recurrenceRule: patch.recurrenceRule } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
    updatedAt: new Date().toISOString(),
  };
}

export function shouldUseTaskUpdateEndpoint(patch: UpdateOutlineNodeInput): boolean {
  return (
    patch.checked !== null &&
    patch.collapsed === undefined &&
    patch.sourceBindingId === undefined &&
    patch.rolledOverToDocId === undefined &&
    patch.spawnedNextNodeId === undefined
  );
}

function isGhostEmptyRootNode(
  node: OutlineNode,
  childrenParents: ReadonlySet<OutlineNodeId>,
  bindingsByNode: ReadonlyMap<OutlineNodeId, readonly AdeThreadBinding[]> | undefined,
  focusRootId: OutlineNodeId | null | undefined,
): boolean {
  const idStr = String(node.id);
  if (idStr.startsWith("temp_") || idStr.startsWith("client_")) return false;
  if (node.parentNodeId !== null || node.id === focusRootId) return false;
  if (node.checked !== null) return false;
  if (node.contentMarkdown.trim() !== "" || (node.contentText ?? "").trim() !== "") return false;
  if ((node.noteMarkdown ?? "").trim() !== "") return false;
  if (childrenParents.has(node.id)) return false;
  if (node.sourceBindingId || node.mirrorOfNodeId || node.rolledOverToDocId) return false;
  return (bindingsByNode?.get(node.id)?.length ?? 0) === 0;
}

/**
 * Strips leading pristine empty root placeholders seeded before substantive outline items so
 * Daily views never open with a blank ghost bullet row pushing real tasks down. Keeps a single
 * empty row when the document contains no substantive root nodes yet.
 */
export function omitLeadingGhostEmptyRootNodes(
  nodes: readonly OutlineNode[],
  bindingsByNode?: ReadonlyMap<OutlineNodeId, readonly AdeThreadBinding[]>,
  focusRootId?: OutlineNodeId | null,
): readonly OutlineNode[] {
  const active = nodes.filter((n) => n.deletedAt === null);
  const childrenParents = new Set<OutlineNodeId>();
  const roots: OutlineNode[] = [];
  for (const node of active) {
    if (node.parentNodeId) childrenParents.add(node.parentNodeId);
    else roots.push(node);
  }
  if (roots.length <= 1) return nodes;
  roots.sort((a, b) => compareOrderKeys(a.orderKey, b.orderKey));

  const leadingGhostIds = new Set<OutlineNodeId>();
  for (const root of roots) {
    if (!isGhostEmptyRootNode(root, childrenParents, bindingsByNode, focusRootId)) break;
    leadingGhostIds.add(root.id);
  }
  if (leadingGhostIds.size === 0 || leadingGhostIds.size >= roots.length) return nodes;
  return nodes.filter((node) => !leadingGhostIds.has(node.id));
}
