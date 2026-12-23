import {
  asAttachmentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityTagId,
  asLinkId,
  asOutlineNodeId,
  asSpaceId,
  COMMENT_STATUSES,
  ENTITY_LINK_REANCHOR_STATUSES,
  type CreateEntityLinkInput,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityTagRecord,
  type ObjectBlobRecord,
  type SyncMutationOp,
} from "@inkade/core";
import { rewriteMarkdownReferences } from "./attachments.ts";

function remapAnchorNodeId<T extends { readonly nodeId?: string | null | undefined }>(
  anchor: T | null | undefined,
  idMap: ReadonlyMap<string, string>,
): T | null | undefined {
  if (!anchor || typeof anchor.nodeId !== "string") return anchor;
  return { ...anchor, nodeId: asOutlineNodeId(idMap.get(anchor.nodeId) ?? anchor.nodeId) };
}

export function buildEntityTagOp(
  et: EntityTagRecord,
  mapId: (raw: string) => string,
): SyncMutationOp {
  return {
    op: "relation.mutate",
    relation: "entity_tag",
    action: "attach",
    entityId: asEntityTagId(mapId(et.id)),
    spaceId: asSpaceId(mapId(et.spaceId)),
    targetType: et.entityType,
    targetId: mapId(et.entityId),
    tagKey: et.tagKey,
  };
}

export function buildEntityCommentOps(
  comment: EntityCommentRecord,
  mapId: (raw: string) => string,
  idMap: ReadonlyMap<string, string>,
): SyncMutationOp[] {
  const mappedId = asEntityCommentId(mapId(comment.id));
  const mappedTargetId = mapId(comment.targetId);
  const mappedParentId = comment.parentId ? asEntityCommentId(mapId(comment.parentId)) : null;
  const remappedAnchor = comment.anchor ? remapAnchorNodeId(comment.anchor, idMap) : null;
  const ops: SyncMutationOp[] = [
    {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: mappedId,
      targetType: comment.targetType,
      targetId: mappedTargetId,
      spaceId: asSpaceId(mapId(comment.spaceId)),
      input: {
        targetType: comment.targetType,
        targetId: mappedTargetId,
        ...(mappedParentId !== null ? { parentId: mappedParentId } : {}),
        anchorKind: comment.anchorKind,
        color: comment.color,
        ...(remappedAnchor !== null && remappedAnchor !== undefined ? { anchor: remappedAnchor } : {}),
        bodyMarkdown: rewriteMarkdownReferences(comment.bodyMarkdown, idMap),
      },
    },
  ];
  if (comment.status === COMMENT_STATUSES.byKey.Resolved) {
    ops.push({
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: mappedId,
      patch: { status: COMMENT_STATUSES.byKey.Resolved },
    });
  }
  return ops;
}

export function buildEntityLinkOps(
  link: EntityLinkRecord,
  mapId: (raw: string) => string,
  idMap: ReadonlyMap<string, string>,
): SyncMutationOp[] {
  const mappedId = asLinkId(mapId(link.id));
  const mappedDstId = link.dstId ? mapId(link.dstId) : null;
  const remappedAnchor = link.anchor ? remapAnchorNodeId(link.anchor, idMap) : null;
  const linkInput: CreateEntityLinkInput = {
    srcType: link.srcType,
    srcId: mapId(link.srcId),
    dstType: link.dstType,
    ...(mappedDstId !== null ? { dstId: mappedDstId } : {}),
    ...(link.dstUnresolvedKey !== null ? { dstUnresolvedKey: link.dstUnresolvedKey } : {}),
    relationKind: link.relationKind,
    ...(remappedAnchor !== null && remappedAnchor !== undefined ? { anchor: remappedAnchor } : {}),
  };
  const ops: SyncMutationOp[] = [
    { op: "relation.mutate", relation: "entity_link", action: "create", entityId: mappedId, input: linkInput },
  ];
  if (link.reanchorStatus !== ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored) {
    ops.push({
      op: "relation.mutate",
      relation: "entity_link",
      action: "update",
      entityId: mappedId,
      patch: { reanchorStatus: link.reanchorStatus },
    });
  }
  return ops;
}

export function buildObjectBlobOp(
  ob: ObjectBlobRecord,
  mapId: (raw: string) => string,
): SyncMutationOp {
  const mappedSourceRefId = ob.sourceRefId ? mapId(ob.sourceRefId) : undefined;
  return {
    op: "relation.mutate",
    relation: "object_blob",
    action: "bind",
    entityId: asEntityAttachmentId(mapId(ob.id)),
    blobId: asAttachmentId(mapId(ob.blobId)),
    targetType: ob.objectType,
    targetId: mapId(ob.objectId),
    role: ob.role,
    source: ob.source,
    ...(mappedSourceRefId ? { sourceRefId: mappedSourceRefId } : {}),
  };
}
