import {
  InkadeError,
  type DocumentId,
  type MoveOutlineNodeInput,
  type OutlineNode,
  type OutlineNodeId,
  type UpdateOutlineNodeInput,
  type UpdateOutlineNodeResult,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  getAllWorkspaceSpaces,
  resolveOutlineNodeDocumentId,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import { resolveCanonicalMirrorSource, syncMirrorClusterOp } from "./mirrors.ts";
import {
  assertOutlineDocScope,
  assertReadableEmbeddedEntity,
  captureOutlineRevisionAuditOp,
  getActiveOutlineDocOrThrow,
  publishOutlineChanged,
  type OutlineServiceDeps,
} from "./types.ts";

export async function updateNodeWithResultOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  nodeId: OutlineNodeId,
  input: UpdateOutlineNodeInput,
  documentIdHint?: DocumentId,
  ctx?: ExecutionContext,
): Promise<UpdateOutlineNodeResult> {
  const updatedResult = await deps.repos.tx.runInTx(async () => {
    const documentId =
      documentIdHint ??
      (await resolveOutlineNodeDocumentId(
        deps.repos.outlineRepo,
        principal.workspaceId,
        nodeId,
      ));
    const [activeDoc, previousNode, allSpaces] = await Promise.all([
      getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, documentId),
      deps.repos.outlineRepo.getOutlineNodeById(documentId, nodeId),
      getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId),
    ]);

    try {
      assertOutlineDocScope(principal, "write", activeDoc, allSpaces);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Outline node "${nodeId}" not found`);
    }

    if (!previousNode || previousNode.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
    }

    if (input.embeddedEntity !== undefined) {
      await assertReadableEmbeddedEntity(deps.repos, principal, input.embeddedEntity);
    }

    let effectiveUpdateInput = input;
    if (input.mirrorOfNodeId) {
      const canonical = await resolveCanonicalMirrorSource(
        deps.repos,
        principal.workspaceId,
        input.mirrorOfNodeId,
        new Set([nodeId]),
      );
      effectiveUpdateInput = { ...input, mirrorOfNodeId: canonical.node.id };
    }

    const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
    const updated = await deps.repos.outlineRepo.updateOutlineNode(
      principal.workspaceId,
      documentId,
      nodeId,
      effectiveUpdateInput,
      {
        actorType: principal.actorType,
        actorId: principal.actorId,
        batchId: batchCtx?.batchId,
        executionMode: batchCtx?.executionMode,
      },
    );

    const hasSubstantiveUpdate =
      input.contentMarkdown !== undefined ||
      input.noteMarkdown !== undefined ||
      input.checked !== undefined ||
      input.embeddedEntity !== undefined;
    const syncedSourceDocument = hasSubstantiveUpdate
      ? await syncMirrorClusterOp(deps, principal, updated)
      : null;

    return {
      doc: activeDoc,
      updated,
      syncedSourceDocument,
    };
  });

  await captureOutlineRevisionAuditOp(
    deps,
    principal,
    updatedResult.doc,
    updatedResult.doc.version,
    `Update outline node ${updatedResult.updated.id} in "${updatedResult.doc.title}"`,
    "outline.update",
    ctx,
  );

  publishOutlineChanged(deps.sseHub, principal, updatedResult.doc, {
    entity: "outline_node",
    action: "updated",
    entityId: updatedResult.updated.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, updatedResult.doc.id);
  await deps.onOutlineWriteWake?.(principal, updatedResult.doc, ctx);

  return {
    node: updatedResult.updated,
    ...(updatedResult.syncedSourceDocument
      ? { syncedSourceDocument: updatedResult.syncedSourceDocument }
      : {}),
  };
}

export async function moveNodeOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  nodeId: OutlineNodeId,
  input: MoveOutlineNodeInput,
  documentIdHint?: DocumentId,
  ctx?: ExecutionContext,
): Promise<OutlineNode> {
  const documentId =
    documentIdHint ??
    (await resolveOutlineNodeDocumentId(
      deps.repos.outlineRepo,
      principal.workspaceId,
      nodeId,
    ));
  const doc = await getActiveOutlineDocOrThrow(
    deps.repos,
    principal.workspaceId,
    documentId,
  );
  const allSpaces = await getAllWorkspaceSpaces(
    deps.repos.spaceRepo,
    principal.workspaceId,
  );
  try {
    assertOutlineDocScope(principal, "write", doc, allSpaces);
  } catch (err) {
    rethrowAsResourceNotFound(err, `Outline node "${nodeId}" not found`);
  }

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const moved = await deps.repos.outlineRepo.moveOutlineNode(
    principal.workspaceId,
    documentId,
    nodeId,
    input,
    {
      actorType: principal.actorType,
      actorId: principal.actorId,
      batchId: batchCtx?.batchId,
      executionMode: batchCtx?.executionMode,
    },
  );

  await captureOutlineRevisionAuditOp(
    deps,
    principal,
    doc,
    doc.version,
    `Move outline node ${moved.id} in "${doc.title}"`,
    "outline.move",
    ctx,
  );

  publishOutlineChanged(deps.sseHub, principal, doc, {
    entity: "outline_node",
    action: "moved",
    entityId: moved.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, doc.id);
  await deps.onOutlineWriteWake?.(principal, doc, ctx);
  return moved;
}

export async function softDeleteNodeOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  nodeId: OutlineNodeId,
  documentIdHint?: DocumentId,
  ctx?: ExecutionContext,
): Promise<readonly OutlineNode[]> {
  const documentId =
    documentIdHint ??
    (await resolveOutlineNodeDocumentId(
      deps.repos.outlineRepo,
      principal.workspaceId,
      nodeId,
    ));
  const doc = await getActiveOutlineDocOrThrow(
    deps.repos,
    principal.workspaceId,
    documentId,
  );
  const allSpaces = await getAllWorkspaceSpaces(
    deps.repos.spaceRepo,
    principal.workspaceId,
  );
  try {
    assertOutlineDocScope(principal, "soft_delete", doc, allSpaces);
  } catch (err) {
    rethrowAsResourceNotFound(err, `Outline node "${nodeId}" not found`);
  }

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const deleted = await deps.repos.outlineRepo.softDeleteOutlineNode(
    principal.workspaceId,
    documentId,
    nodeId,
    {
      actorType: principal.actorType,
      actorId: principal.actorId,
      batchId: batchCtx?.batchId,
      executionMode: batchCtx?.executionMode,
    },
  );

  await captureOutlineRevisionAuditOp(
    deps,
    principal,
    doc,
    doc.version,
    `Delete outline node ${nodeId} in "${doc.title}"`,
    "outline.delete",
    ctx,
  );

  publishOutlineChanged(deps.sseHub, principal, doc, {
    entity: "outline_node",
    action: "deleted",
    entityId: nodeId,
  });
  deps.onDocumentChanged?.(principal.workspaceId, doc.id);
  await deps.onOutlineWriteWake?.(principal, doc, ctx);
  return deleted;
}
