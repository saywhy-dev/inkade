import {
  asOutlineNodeId,
  type CreateOutlineNodeInput,
  createOrderKeyBetween,
  type OutlineNode,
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
