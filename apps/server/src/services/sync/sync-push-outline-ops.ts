import {
  asOutlineNodeId,
  ID_PREFIXES,
  InkadeError,
  markdownToPlainText,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  OUTLINE_CONCURRENT_FIELDS,
  canonicalOutlineFieldValue,
  type Space,
  type SpaceId,
  type SyncMutationOp,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { assertSyncDeterministicId, resolveSyncActorMeta } from "./sync-push-document-helpers.ts";
import type { SyncPushServiceDeps } from "./sync-push-entity-types.ts";
import { reconcileInlineBlobRefsInTx } from "../inline-blob-refs.ts";
import { syncInlineRefsKey } from "./sync-push-inline-refs.ts";
import {
  assertOutlineEmbeddedEntityReadable,
  findNearestAliveAncestorId,
  resolveAuthorizedMirrorTarget,
  syncPermittedMirrorSiblings,
  validateSiblingPositionRefs,
  wouldCreateParentCycle,
} from "./sync-push-outline-helpers.ts";

export type OutlineBatchSubOp = Extract<
  SyncMutationOp,
  { op: "outline.batch" }
>["operations"][number];

function hasSubstantiveUpdateFields(
  subOp: Extract<OutlineBatchSubOp, { op: "update" }>,
): boolean {
  return (
    subOp.contentMarkdown !== undefined ||
    subOp.noteMarkdown !== undefined ||
    subOp.checked !== undefined ||
    subOp.embeddedEntity !== undefined ||
    subOp.mirrorOfNodeId !== undefined ||
    subOp.rolledOverToDocId !== undefined
  );
}

export async function executeOutlineCreateOp(
  deps: SyncPushServiceDeps,
  principal: Principal,
  docId: DocumentId,
  spaces: readonly Space[],
  subOp: Extract<OutlineBatchSubOp, { op: "create" }>,
  warnings: string[],
  nodeMap: Map<string, OutlineNode>,
  spaceId: SpaceId,
): Promise<boolean> {
  if (!subOp.id) {
    throw new InkadeError("VALIDATION_ERROR", "Missing deterministic outline node id in create op");
  }
  assertSyncDeterministicId(ID_PREFIXES.outlineNode, subOp.id, "outline.batch create");

  if (nodeMap.has(subOp.id)) {
    return false;
  }
  await assertOutlineEmbeddedEntityReadable(deps, principal, subOp.embeddedEntity);

  let resolvedParentId: OutlineNodeId | null = null;
  if (subOp.parentNodeId === subOp.id) {
    throw new InkadeError(
      "INVALID_PARENT_CYCLE",
      `Outline node "${subOp.id}" cannot be its own parent`,
    );
  }
  if (subOp.parentNodeId) {
    const parent = nodeMap.get(subOp.parentNodeId);
    if (!parent || parent.deletedAt !== null) {
      warnings.push(
        `Parent ${subOp.parentNodeId} missing or deleted for ${subOp.id}; attached to document root`,
      );
    } else {
      resolvedParentId = parent.id;
    }
  }

  const { afterNodeId, beforeNodeId, orderKey } = validateSiblingPositionRefs(
    nodeMap,
    resolvedParentId,
    subOp.afterNodeId,
    subOp.beforeNodeId,
    subOp.explicitOrderKey ?? subOp.orderKey,
    subOp.id,
    warnings,
  );

  const authorizedMirrorId = await resolveAuthorizedMirrorTarget(
    deps,
    principal,
    spaces,
    subOp.mirrorOfNodeId,
    warnings,
    subOp.id,
  );

  let effectiveEmbeddedEntity = subOp.embeddedEntity;
  if (
    effectiveEmbeddedEntity === undefined &&
    authorizedMirrorId !== undefined &&
    authorizedMirrorId !== null
  ) {
    const mirrorSource =
      nodeMap.get(authorizedMirrorId) ??
      (await deps.kernel.proseTree.findOutlineNodeByIdInWorkspace(
        principal.workspaceId,
        authorizedMirrorId,
      ))?.node;
    if (mirrorSource?.embeddedEntity !== undefined && mirrorSource.embeddedEntity !== null) {
      await assertOutlineEmbeddedEntityReadable(deps, principal, mirrorSource.embeddedEntity);
      effectiveEmbeddedEntity = mirrorSource.embeddedEntity;
    }
  }

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const created = await deps.kernel.proseTree.createOutlineNode(
    principal.workspaceId,
    {
      documentId: docId,
      parentNodeId: resolvedParentId,
      afterNodeId,
      beforeNodeId,
      ...(orderKey !== undefined ? { orderKey } : {}),
      contentMarkdown: subOp.contentMarkdown,
      noteMarkdown: subOp.noteMarkdown,
      collapsed: subOp.collapsed,
      checked: subOp.checked,
      ...(effectiveEmbeddedEntity !== undefined ? { embeddedEntity: effectiveEmbeddedEntity } : {}),
      ...(authorizedMirrorId !== undefined ? { mirrorOfNodeId: authorizedMirrorId } : {}),
    },
    {
      id: asOutlineNodeId(subOp.id),
      recordRevision: false,
      actorType,
      actorId,
    },
  );
  nodeMap.set(created.id, created);
  const prepared = deps.preparedInlineRefs?.get(
    syncInlineRefsKey("outline_node", created.id),
  );
  if (prepared) {
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: principal.workspaceId,
      objectType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      objectId: created.id,
      prepared,
      spaceId,
    });
  }
  return true;
}

export async function executeOutlineMoveOp(
  deps: SyncPushServiceDeps,
  principal: Principal,
  docId: DocumentId,
  subOp: Extract<OutlineBatchSubOp, { op: "move" }>,
  warnings: string[],
  nodeMap: Map<string, OutlineNode>,
): Promise<boolean> {
  const existing = nodeMap.get(subOp.nodeId);
  if (!existing || existing.deletedAt !== null) {
    warnings.push(`Skipped move for missing or deleted node ${subOp.nodeId}`);
    return false;
  }

  let resolvedParentId: OutlineNodeId | null = null;
  if (subOp.parentNodeId !== null && subOp.parentNodeId !== undefined) {
    if (subOp.parentNodeId === existing.id) {
      throw new InkadeError(
        "INVALID_PARENT_CYCLE",
        `Outline node "${subOp.nodeId}" cannot be its own parent`,
      );
    }
    const targetParent = nodeMap.get(subOp.parentNodeId);
    if (!targetParent || targetParent.deletedAt !== null) {
      warnings.push(
        `Move target parent ${subOp.parentNodeId} missing or deleted for ${subOp.nodeId}; moved to root`,
      );
    } else if (wouldCreateParentCycle(nodeMap, existing.id, targetParent.id)) {
      warnings.push(
        `Move would create ancestor cycle for ${subOp.nodeId} -> ${subOp.parentNodeId}; moved to root`,
      );
    } else {
      resolvedParentId = targetParent.id;
    }
  }

  const { afterNodeId, beforeNodeId, orderKey } = validateSiblingPositionRefs(
    nodeMap,
    resolvedParentId,
    subOp.afterNodeId,
    subOp.beforeNodeId,
    subOp.explicitOrderKey ?? subOp.orderKey,
    existing.id,
    warnings,
  );

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const moved = await deps.kernel.proseTree.moveOutlineNode(
    principal.workspaceId,
    docId,
    existing.id,
    {
      parentNodeId: resolvedParentId,
      afterNodeId,
      beforeNodeId,
      ...(orderKey !== undefined ? { orderKey } : {}),
    },
    {
      recordRevision: false,
      actorType,
      actorId,
    },
  );
  nodeMap.set(moved.id, moved);
  return true;
}

export async function executeOutlineDeleteOp(
  deps: SyncPushServiceDeps,
  principal: Principal,
  docId: DocumentId,
  subOp: Extract<OutlineBatchSubOp, { op: "delete" }>,
  nodeMap: Map<string, OutlineNode>,
): Promise<boolean> {
  const existing = nodeMap.get(subOp.nodeId);
  if (!existing || existing.deletedAt !== null) {
    return false;
  }
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const deletedNodes = await deps.kernel.proseTree.softDeleteOutlineNode(
    principal.workspaceId,
    docId,
    existing.id,
    { recordRevision: false, actorType, actorId },
  );
  for (const deletedNode of deletedNodes) {
    nodeMap.set(deletedNode.id, deletedNode);
  }
  return true;
}

export async function executeOutlineUpdateOp(
  deps: SyncPushServiceDeps,
  principal: Principal,
  doc: DocumentRecord,
  spaces: readonly Space[],
  subOp: Extract<OutlineBatchSubOp, { op: "update" }>,
  warnings: string[],
  nodeMap: Map<string, OutlineNode>,
  spaceId: SpaceId,
): Promise<boolean> {
  const existing = nodeMap.get(subOp.nodeId);
  if (!existing) {
    warnings.push(`Skipped update for missing node ${subOp.nodeId}`);
    return false;
  }
  await assertOutlineEmbeddedEntityReadable(deps, principal, subOp.embeddedEntity);

  const unchanged =
    existing.deletedAt === null &&
    OUTLINE_CONCURRENT_FIELDS.every((field) => {
      const requested = (subOp as unknown as Record<string, unknown>)[field];
      if (requested === undefined) return true;
      const authoritative = (existing as unknown as Record<string, unknown>)[field];
      return (
        canonicalOutlineFieldValue(field, requested) ===
        canonicalOutlineFieldValue(field, authoritative)
      );
    });
  if (unchanged) return false;

  const now = new Date().toISOString();
  if (existing.deletedAt !== null) {
    if (!hasSubstantiveUpdateFields(subOp)) {
      warnings.push(`Skipped collapse-only update on deleted node ${subOp.nodeId}`);
      return false;
    }
    const resurrectParentId = findNearestAliveAncestorId(
      nodeMap,
      existing.parentNodeId,
      existing.id,
    );
    const resurrectedNode: OutlineNode = {
      ...existing,
      parentNodeId: resurrectParentId,
      deletedAt: null,
    };
    const safeNoteMarkdown = existing.noteMarkdown ?? "";
    await deps.kernel.proseTree.upsertOutlineNodeFromSnapshot(doc.id, resurrectedNode, {
      contentText: markdownToPlainText(existing.contentMarkdown),
      noteMarkdown: safeNoteMarkdown,
      noteText: safeNoteMarkdown ? markdownToPlainText(safeNoteMarkdown) : "",
      updatedAt: now,
    });
    nodeMap.set(resurrectedNode.id, resurrectedNode);
    warnings.push(
      `Resurrected deleted node ${subOp.nodeId} under ancestor ${resurrectParentId ?? "root"}`,
    );
  }

  const authorizedMirrorId =
    subOp.mirrorOfNodeId !== undefined
      ? await resolveAuthorizedMirrorTarget(
          deps,
          principal,
          spaces,
          subOp.mirrorOfNodeId,
          warnings,
          subOp.nodeId,
        )
      : undefined;

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const updateInput = {
    ...(subOp.contentMarkdown !== undefined ? { contentMarkdown: subOp.contentMarkdown } : {}),
    ...(subOp.noteMarkdown !== undefined ? { noteMarkdown: subOp.noteMarkdown } : {}),
    ...(subOp.collapsed !== undefined ? { collapsed: subOp.collapsed } : {}),
    ...(subOp.checked !== undefined ? { checked: subOp.checked } : {}),
    ...(subOp.embeddedEntity !== undefined ? { embeddedEntity: subOp.embeddedEntity } : {}),
    ...(authorizedMirrorId !== undefined ? { mirrorOfNodeId: authorizedMirrorId } : {}),
    ...(subOp.rolledOverToDocId !== undefined
      ? { rolledOverToDocId: subOp.rolledOverToDocId }
      : {}),
  };

  const updatedNode = await deps.kernel.proseTree.updateOutlineNode(
    principal.workspaceId,
    doc.id,
    subOp.nodeId,
    updateInput,
    { recordRevision: false, actorType, actorId },
  );
  nodeMap.set(updatedNode.id, updatedNode);

  const prepared = deps.preparedInlineRefs?.get(
    syncInlineRefsKey("outline_node", updatedNode.id),
  );
  if (prepared) {
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: principal.workspaceId,
      objectType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      objectId: updatedNode.id,
      prepared,
      spaceId,
    });
  }

  if (hasSubstantiveUpdateFields(subOp)) {
    await syncPermittedMirrorSiblings(deps, principal, spaces, updatedNode);
  }

  return true;
}
