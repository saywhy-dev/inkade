import type {
  DocumentId,
  MoveOutlineNodeInput,
  OutlineNode,
  OutlineNodeId,
  UpdateOutlineNodeInput,
  UpdateOutlineNodeResult,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  resolveOutlineNodeDocumentId,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import { resolveCanonicalMirrorSource, syncMirrorClusterOp } from "./mirrors.ts";
import { reconcileRecurrenceOnUpdateOp } from "./recurrence.ts";
import {
  captureOutlineRevisionAuditOp,
  flushPendingOutlineEvents,
  getActiveOutlineDocOrThrow,
  type OutlineServiceDeps,
  type PendingOutlineEvent,
} from "./types.ts";

export async function updateNodeWithResultOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  nodeId: OutlineNodeId,
  input: UpdateOutlineNodeInput,
  documentIdHint?: DocumentId,
  ctx?: ExecutionContext,
): Promise<UpdateOutlineNodeResult> {
  const pendingEvents: PendingOutlineEvent[] = [];
  const { doc, result } = await deps.repos.tx.runInTx(async () => {
    const documentId =
      documentIdHint ??
      (await resolveOutlineNodeDocumentId(deps.repos.outlineRepo, principal.workspaceId, nodeId));
    const [activeDoc, previous, allSpaces] = await Promise.all([
      getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, documentId),
      deps.repos.outlineRepo.getOutlineNodeById(documentId, nodeId),
      getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId),
    ]);
    // A hidden parent document must be indistinguishable from an absent node, and the error must
    // never name the hidden `doc_*` id.
    try {
      assertScope(
        principal.scope,
        "write",
        { spaceId: activeDoc.spaceId, kind: activeDoc.kind, tags: activeDoc.tags },
        allSpaces,
      );
    } catch (err) {
      rethrowAsResourceNotFound(err, `Outline node "${nodeId}" not found`);
    }

    let effectiveUpdateInput = input;
    if (input.mirrorOfNodeId !== undefined && input.mirrorOfNodeId !== null) {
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

    await captureOutlineRevisionAuditOp(
      deps,
      principal,
      activeDoc,
      activeDoc.version,
      `Updated outline node "${nodeId}"`,
      "outline.node.update",
      ctx,
    );

    pendingEvents.push({
      doc: activeDoc,
      payload: {
        entity: "outline",
        action: "updated",
        entityId: updated.id,
        relatedDocumentId: activeDoc.id,
      },
    });

    const {
      node: updatedWithRecurrence,
      spawnedNextNode,
      deletedSpawnedNodeId,
    } = await reconcileRecurrenceOnUpdateOp(
      deps,
      principal,
      activeDoc,
      previous,
      updated,
      allSpaces,
      pendingEvents,
    );

    await syncMirrorClusterOp(deps, principal, updatedWithRecurrence, undefined, pendingEvents);

    return {
      doc: activeDoc,
      result: {
        node: updatedWithRecurrence,
        ...(spawnedNextNode ? { spawnedNextNode } : {}),
        ...(deletedSpawnedNodeId ? { deletedSpawnedNodeId } : {}),
      },
    };
  });

  flushPendingOutlineEvents(deps, principal, pendingEvents);
  await deps.wakeService?.claimUnownedForDocumentWrite(principal, doc.id, ctx?.bridgeContext);
  return result;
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
    (await resolveOutlineNodeDocumentId(deps.repos.outlineRepo, principal.workspaceId, nodeId));
  const doc = await getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, documentId);
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  try {
    assertScope(
      principal.scope,
      "write",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );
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
    `Moved outline node "${nodeId}"`,
    "outline.node.move",
    ctx,
  );

  publishDocumentEntityChanged(deps.sseHub, principal, doc, {
    entity: "outline",
    action: "moved",
    entityId: moved.id,
    relatedDocumentId: doc.id,
  });
  await deps.wakeService?.claimUnownedForDocumentWrite(principal, doc.id, ctx?.bridgeContext);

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
    (await resolveOutlineNodeDocumentId(deps.repos.outlineRepo, principal.workspaceId, nodeId));
  const doc = await getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, documentId);
  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  try {
    assertScope(
      principal.scope,
      "soft_delete",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );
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
    `Deleted outline subtree (${deleted.length} nodes)`,
    "outline.node.delete",
    ctx,
  );

  publishDocumentEntityChanged(deps.sseHub, principal, doc, {
    entity: "outline",
    action: "deleted",
    entityId: deleted[0]?.id ?? nodeId,
    relatedDocumentId: doc.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, doc.id);

  return deleted;
}
