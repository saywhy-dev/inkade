import {
  DOCUMENT_KINDS,
  InkadeError,
  type DocumentId,
  type MoveOutlineNodeInput,
  type OutlineNode,
  type OutlineNodeId,
  type UpdateOutlineNodeInput,
  type UpdateOutlineNodeResult,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { assertOutlineNodeLimits } from "@inkade/core/validators";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  getAllWorkspaceSpaces,
  resolveOutlineNodeDocumentId,
  resolvePrincipalActorKey,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import {
  prepareInlineBlobRefs,
  reconcileInlineBlobRefsInTx,
} from "../inline-blob-refs.ts";
import { resolveCanonicalMirrorSource, syncMirrorClusterOp } from "./mirrors.ts";
import {
  assertIsOutlineDocument,
  assertMergedOutlineDocumentLimits,
  assertOutlineDocScope,
  assertOutlineInlineTagsAllowed,
  assertReadableEmbeddedEntity,
  captureOutlineRevisionAuditOp,
  flushPendingOutlineEvents,
  getActiveOutlineDocOrThrow,
  publishOutlineEventAfterCommit,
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
  // Mirror-cluster effects are collected inside the transaction and emitted after it commits.
  const pendingEvents: PendingOutlineEvent[] = [];
  const documentId =
    documentIdHint ??
    (await resolveOutlineNodeDocumentId(deps.kernel, principal.workspaceId, nodeId));
  const [previousNodeForRefs, allSpaces] = await Promise.all([
    deps.kernel.proseTree.getOutlineNodeById(documentId, nodeId),
    getAllWorkspaceSpaces(deps.kernel.workspaceAuth, principal.workspaceId),
  ]);
  const prepared = await prepareInlineBlobRefs(
    deps.kernel,
    principal,
    [
      input.contentMarkdown ?? previousNodeForRefs?.contentMarkdown ?? "",
      input.noteMarkdown ?? previousNodeForRefs?.noteMarkdown ?? "",
    ],
    allSpaces,
    [],
    [previousNodeForRefs?.contentMarkdown ?? "", previousNodeForRefs?.noteMarkdown ?? ""],
  );
  const updatedResult = await deps.kernel.tx.runInTx(async () => {
    const [activeDoc, previousNode] = await Promise.all([
      getActiveOutlineDocOrThrow(deps.kernel, principal.workspaceId, documentId),
      deps.kernel.proseTree.getOutlineNodeById(documentId, nodeId),
    ]);

    try {
      assertOutlineDocScope(principal, "write", activeDoc, allSpaces);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Outline node "${nodeId}" not found`);
    }
    assertIsOutlineDocument(activeDoc);

    if (!previousNode || previousNode.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
    }

    if (input.embeddedEntity !== undefined) {
      await assertReadableEmbeddedEntity(deps.kernel, principal, input.embeddedEntity);
    }

    let effectiveUpdateInput = input;
    if (input.mirrorOfNodeId) {
      const initialMatch = await deps.kernel.proseTree.findOutlineNodeByIdInWorkspace(
        principal.workspaceId,
        input.mirrorOfNodeId,
      );
      if (!initialMatch || initialMatch.node.deletedAt !== null) {
        throw new InkadeError("NOT_FOUND", `Outline node "${input.mirrorOfNodeId}" not found`);
      }
      const initialDoc = await deps.kernel.proseTree.getDocumentById(
        principal.workspaceId,
        initialMatch.documentId,
      );
      if (!initialDoc || initialDoc.trashedAt !== null) {
        throw new InkadeError("NOT_FOUND", `Outline node "${input.mirrorOfNodeId}" not found`);
      }
      assertOutlineDocScope(principal, "read", initialDoc, allSpaces);
      assertIsOutlineDocument(initialDoc);
      const canonical = await resolveCanonicalMirrorSource(
        deps.kernel,
        principal.workspaceId,
        input.mirrorOfNodeId,
        new Set([nodeId]),
      );
      if (canonical.documentId !== initialMatch.documentId) {
        const canonicalDoc = await deps.kernel.proseTree.getDocumentById(
          principal.workspaceId,
          canonical.documentId,
        );
        if (!canonicalDoc || canonicalDoc.trashedAt !== null) {
          throw new InkadeError("NOT_FOUND", `Outline node "${input.mirrorOfNodeId}" not found`);
        }
        assertOutlineDocScope(principal, "read", canonicalDoc, allSpaces);
        assertIsOutlineDocument(canonicalDoc);
      }
      effectiveUpdateInput = { ...input, mirrorOfNodeId: canonical.node.id };
    }

    const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
    assertOutlineNodeLimits({
      contentMarkdown: effectiveUpdateInput.contentMarkdown,
      noteMarkdown: effectiveUpdateInput.noteMarkdown,
    });
    assertOutlineInlineTagsAllowed(principal, "write", activeDoc, allSpaces, [
      effectiveUpdateInput.contentMarkdown ?? previousNode.contentMarkdown,
      effectiveUpdateInput.noteMarkdown ?? previousNode.noteMarkdown,
    ]);
    if (activeDoc.kind === DOCUMENT_KINDS.byKey.Outline) {
      const existingNodes = await deps.kernel.proseTree.listOutlineNodes(documentId);
      assertMergedOutlineDocumentLimits(
        activeDoc,
        existingNodes
          .filter((node) => node.deletedAt === null)
          .map((node) =>
            node.id === nodeId
              ? {
                  contentMarkdown:
                    effectiveUpdateInput.contentMarkdown ?? previousNode.contentMarkdown,
                  noteMarkdown: effectiveUpdateInput.noteMarkdown ?? previousNode.noteMarkdown,
                }
              : {
                  contentMarkdown: node.contentMarkdown,
                  noteMarkdown: node.noteMarkdown,
                },
          ),
      );
    }
    const updated = await deps.kernel.proseTree.updateOutlineNode(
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

    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: principal.workspaceId,
      objectType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      objectId: updated.id,
      prepared,
      spaceId: activeDoc.spaceId,
      callerActorKey: resolvePrincipalActorKey(principal),
    });

    const hasSubstantiveUpdate =
      input.contentMarkdown !== undefined ||
      input.noteMarkdown !== undefined ||
      input.checked !== undefined ||
      input.embeddedEntity !== undefined;
    const syncedSourceDocument = hasSubstantiveUpdate
      ? await syncMirrorClusterOp(deps, principal, updated, pendingEvents, undefined, ctx)
      : null;

    await captureOutlineRevisionAuditOp(
      deps,
      principal,
      activeDoc,
      activeDoc.version,
      `Update outline node ${updated.id} in "${activeDoc.title}"`,
      "outline.update",
      ctx,
    );

    return {
      doc: activeDoc,
      updated,
      syncedSourceDocument,
    };
  });

  pendingEvents.push({
    doc: updatedResult.doc,
    entity: CORE_ENTITY_TYPES.byKey.OutlineNode,
    action: "updated",
    entityId: updatedResult.updated.id,
  });
  flushPendingOutlineEvents(deps, principal, pendingEvents, ctx);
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
    (await resolveOutlineNodeDocumentId(deps.kernel, principal.workspaceId, nodeId));
  const { doc, moved } = await deps.kernel.tx.runInTx(async () => {
    const [activeDoc, allSpaces] = await Promise.all([
      getActiveOutlineDocOrThrow(deps.kernel, principal.workspaceId, documentId),
      getAllWorkspaceSpaces(deps.kernel.workspaceAuth, principal.workspaceId),
    ]);
    try {
      assertOutlineDocScope(principal, "write", activeDoc, allSpaces);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Outline node "${nodeId}" not found`);
    }
    assertIsOutlineDocument(activeDoc);

    const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
    const nextMoved = await deps.kernel.proseTree.moveOutlineNode(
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
      activeDoc,
      activeDoc.version,
      `Move outline node ${nextMoved.id} in "${activeDoc.title}"`,
      "outline.move",
      ctx,
    );
    return { doc: activeDoc, moved: nextMoved };
  });

  publishOutlineEventAfterCommit(
    deps,
    principal,
    { doc, entity: CORE_ENTITY_TYPES.byKey.OutlineNode, action: "moved", entityId: moved.id },
    ctx,
  );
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
    (await resolveOutlineNodeDocumentId(deps.kernel, principal.workspaceId, nodeId));
  const { doc, deleted } = await deps.kernel.tx.runInTx(async () => {
    const [activeDoc, allSpaces] = await Promise.all([
      getActiveOutlineDocOrThrow(deps.kernel, principal.workspaceId, documentId),
      getAllWorkspaceSpaces(deps.kernel.workspaceAuth, principal.workspaceId),
    ]);
    try {
      assertOutlineDocScope(principal, "soft_delete", activeDoc, allSpaces);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Outline node "${nodeId}" not found`);
    }
    assertIsOutlineDocument(activeDoc);

    const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
    const nextDeleted = await deps.kernel.proseTree.softDeleteOutlineNode(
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
      activeDoc,
      activeDoc.version,
      `Delete outline node ${nodeId} in "${activeDoc.title}"`,
      "outline.delete",
      ctx,
    );
    return { doc: activeDoc, deleted: nextDeleted };
  });

  publishOutlineEventAfterCommit(
    deps,
    principal,
    { doc, entity: CORE_ENTITY_TYPES.byKey.OutlineNode, action: "deleted", entityId: nodeId },
    ctx,
  );
  await deps.onOutlineWriteWake?.(principal, doc, ctx);
  return deleted;
}
