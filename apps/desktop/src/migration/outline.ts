import {
  asDocumentId,
  isValidOrderKey,
  type DocumentId,
  type EntityRef,
  type OutlineNode,
  type OutlineNodeId,
  type SyncOutlineBatchOperation,
} from "@inkade/core";
import { rewriteMarkdownReferences } from "./attachments.ts";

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

function remapEmbeddedEntity(
  embeddedEntity: EntityRef | null | undefined,
  idMap: ReadonlyMap<string, string>,
): EntityRef | null | undefined {
  if (embeddedEntity === undefined || embeddedEntity === null) {
    return embeddedEntity;
  }
  return {
    entityType: embeddedEntity.entityType,
    entityId: idMap.get(embeddedEntity.entityId) ?? embeddedEntity.entityId,
  };
}

export function toOutlineBatchCreateOp(
  node: OutlineNode,
  mappedNodeId: OutlineNodeId,
  mappedParentId: OutlineNodeId | null,
  mappedMirrorId: OutlineNodeId | null,
  idMap: ReadonlyMap<string, string>,
): SyncOutlineBatchOperation {
  const mappedEmbeddedEntity = remapEmbeddedEntity(node.embeddedEntity, idMap);
  return {
    op: "create",
    id: mappedNodeId,
    parentNodeId: mappedParentId,
    contentMarkdown: rewriteMarkdownReferences(node.contentMarkdown, idMap),
    ...(node.noteMarkdown
      ? { noteMarkdown: rewriteMarkdownReferences(node.noteMarkdown, idMap) }
      : {}),
    ...(node.checked !== null ? { checked: node.checked } : {}),
    collapsed: node.collapsed,
    ...(isValidOrderKey(node.orderKey)
      ? { explicitOrderKey: node.orderKey, orderKey: node.orderKey }
      : {}),
    ...(mappedMirrorId !== null ? { mirrorOfNodeId: mappedMirrorId } : {}),
    ...(mappedEmbeddedEntity !== undefined ? { embeddedEntity: mappedEmbeddedEntity } : {}),
  };
}

export function toOutlineBatchRolloverUpdateOp(
  node: OutlineNode,
  mappedNodeId: OutlineNodeId,
  idMap: ReadonlyMap<string, string>,
): SyncOutlineBatchOperation | null {
  if (!node.rolledOverToDocId) {
    return null;
  }
  return {
    op: "update",
    nodeId: mappedNodeId,
    rolledOverToDocId: asDocumentId(idMap.get(node.rolledOverToDocId) ?? node.rolledOverToDocId),
  };
}
