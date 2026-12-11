import { asDocumentId, asHighlightId, isValidOrderKey } from "@inkade/core";
import type { DocumentId, OutlineNode, OutlineNodeId, SyncOutlineBatchOperation } from "@inkade/core";
import { rewriteAttachmentUrlsInText } from "./attachments.ts";

export function groupConsecutiveNodesByDoc(
  sortedNodes: readonly OutlineNode[],
): Array<{ readonly documentId: DocumentId; readonly nodes: readonly OutlineNode[] }> {
  const groups: Array<{ documentId: DocumentId; nodes: OutlineNode[] }> = [];
  for (const node of sortedNodes) {
    const lastGroup = groups[groups.length - 1];
    if (lastGroup && lastGroup.documentId === node.documentId && lastGroup.nodes.length < 100) {
      lastGroup.nodes.push(node);
    } else {
      groups.push({ documentId: node.documentId, nodes: [node] });
    }
  }
  return groups;
}

export function toOutlineBatchCreateOp(
  node: OutlineNode,
  mappedNodeId: OutlineNodeId,
  mappedParentId: OutlineNodeId | null,
  mappedMirrorId: OutlineNodeId | null,
  idMap: ReadonlyMap<string, string>,
): SyncOutlineBatchOperation {
  const mappedSourceDocId =
    node.sourceDocId !== undefined && node.sourceDocId !== null
      ? asDocumentId(idMap.get(node.sourceDocId) ?? node.sourceDocId)
      : node.sourceDocId;
  const mappedSourceHighlightId =
    node.sourceHighlightId !== undefined && node.sourceHighlightId !== null
      ? asHighlightId(idMap.get(node.sourceHighlightId) ?? node.sourceHighlightId)
      : node.sourceHighlightId;

  return {
    op: "create",
    id: mappedNodeId,
    parentNodeId: mappedParentId,
    contentMarkdown: rewriteAttachmentUrlsInText(node.contentMarkdown, idMap),
    ...(node.noteMarkdown
      ? { noteMarkdown: rewriteAttachmentUrlsInText(node.noteMarkdown, idMap) }
      : {}),
    ...(node.checked !== null ? { checked: node.checked } : {}),
    collapsed: node.collapsed,
    ...(isValidOrderKey(node.orderKey)
      ? { explicitOrderKey: node.orderKey, orderKey: node.orderKey }
      : {}),
    ...(node.priority !== null && node.priority !== undefined ? { priority: node.priority } : {}),
    ...(node.scheduledDate !== null && node.scheduledDate !== undefined
      ? { scheduledDate: node.scheduledDate }
      : {}),
    ...(node.scheduledSlot !== null && node.scheduledSlot !== undefined
      ? { scheduledSlot: node.scheduledSlot }
      : {}),
    ...(node.scheduledStartMin !== null && node.scheduledStartMin !== undefined
      ? { scheduledStartMin: node.scheduledStartMin }
      : {}),
    ...(node.dueDate !== null && node.dueDate !== undefined ? { dueDate: node.dueDate } : {}),
    ...(node.durationMin !== null && node.durationMin !== undefined
      ? { durationMin: node.durationMin }
      : {}),
    ...(node.recurrenceRule !== null && node.recurrenceRule !== undefined
      ? { recurrenceRule: node.recurrenceRule }
      : {}),
    ...(mappedSourceDocId !== undefined ? { sourceDocId: mappedSourceDocId } : {}),
    ...(mappedSourceHighlightId !== undefined ? { sourceHighlightId: mappedSourceHighlightId } : {}),
    ...(mappedMirrorId !== null ? { mirrorOfNodeId: mappedMirrorId } : {}),
  };
}
