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
import { createRandomId } from "../../lib/random-id.ts";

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
    id: asOutlineNodeId(createRandomId("temp")),
    documentId: vars.documentId,
    parentNodeId: vars.parentNodeId ?? null,
    orderKey:
      vars.orderKey ?? createOrderKeyBetween(afterNode?.orderKey ?? null, beforeNode?.orderKey ?? null),
    contentMarkdown: vars.contentMarkdown,
    contentText: vars.contentMarkdown,
    noteMarkdown: "",
    noteText: "",
    checked: vars.checked ?? null,
    collapsed: vars.collapsed ?? false,
    authorType: vars.authorType ?? "human",
    authorId: null,
    sourceBindingId: vars.sourceBindingId ?? null,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: vars.embeddedEntity ?? null,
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
    ...(patch.noteMarkdown !== undefined ? { noteMarkdown: patch.noteMarkdown } : {}),
    ...(patch.checked !== undefined ? { checked: patch.checked } : {}),
    ...(patch.collapsed !== undefined ? { collapsed: patch.collapsed } : {}),
    ...(patch.sourceBindingId !== undefined ? { sourceBindingId: patch.sourceBindingId } : {}),
    ...(patch.mirrorOfNodeId !== undefined ? { mirrorOfNodeId: patch.mirrorOfNodeId } : {}),
    ...(patch.rolledOverToDocId !== undefined ? { rolledOverToDocId: patch.rolledOverToDocId } : {}),
    ...(patch.embeddedEntity !== undefined ? { embeddedEntity: patch.embeddedEntity } : {}),
    updatedAt: new Date().toISOString(),
  };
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
  if (node.checked !== null || node.embeddedEntity != null) return false;
  if (node.contentMarkdown.trim() !== "" || (node.contentText ?? "").trim() !== "") return false;
  if ((node.noteMarkdown ?? "").trim() !== "") return false;
  if (childrenParents.has(node.id)) return false;
  if (node.sourceBindingId || node.mirrorOfNodeId || node.rolledOverToDocId) return false;
  return (bindingsByNode?.get(node.id)?.length ?? 0) === 0;
}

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

const ISO_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/;

/**
 * Appends a single `[[YYYY-MM-DD]]` origin backlink to a manually rolled-over outline node
 * without duplicating it if the marker is already present.
 */
export function appendRolloverOriginBacklink(
  markdown: string,
  sourceDate: string | null | undefined,
): string {
  if (typeof sourceDate !== "string") return markdown;
  const match = ISO_DATE_PREFIX_RE.exec(sourceDate.trim());
  const isoDate = match?.[1];
  if (!isoDate) return markdown;
  const token = `[[${isoDate}]]`;
  if (markdown.includes(token)) return markdown;
  const trimmed = markdown.trimEnd();
  if (!trimmed) return token;
  return `${trimmed} (${token})`;
}
