import {
  InkadeError,
  OUTLINE_CONCURRENT_FIELDS,
  canonicalOutlineFieldValue,
  type BatchOutlineNodesInput,
  type BatchOutlineNodesRequestInput,
  type BatchOutlineNodesResult,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type RevisionId,
  type SyncOutlineBatchOperation,
} from "@inkade/core";
import type { OutlineRevisionRestoreResult } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  batchMutateOutlineWithTransitionsInTx,
  restoreOutlineRevisionInTx,
  rolloverUncheckedNodesInTx,
} from "../outline-tx-workflows.ts";
import { assertOutlineBatchBaselines } from "./baseline-conflict.ts";
import { orderOutlineNodesTree } from "./tx-helpers.ts";
import { getAllWorkspaceSpaces, resolveOutlineNodeDocumentId } from "../scope-guard.ts";
import { syncMirrorClusterOp } from "./mirrors.ts";
import {
  assertOutlineDocScope,
  assertReadableEmbeddedEntity,
  captureOutlineRevisionAuditOp,
  flushPendingOutlineEvents,
  getActiveOutlineDocOrThrow,
  publishOutlineChanged,
  type OutlineServiceDeps,
  type PendingOutlineEvent,
} from "./types.ts";

export async function rolloverUncheckedNodesOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  fromDocumentId: DocumentId,
  toDocumentId: DocumentId,
): Promise<readonly OutlineNode[]> {
  const [fromDoc, toDoc, allSpaces] = await Promise.all([
    getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, fromDocumentId),
    getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, toDocumentId),
    getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId),
  ]);

  assertOutlineDocScope(principal, "read", fromDoc, allSpaces);
  assertOutlineDocScope(principal, "write", toDoc, allSpaces);

  const inserted = await rolloverUncheckedNodesInTx(
    deps.repos,
    principal.workspaceId,
    fromDoc,
    toDoc,
    {
      actorType: principal.actorType,
      actorId: principal.actorId,
    },
  );

  if (inserted.length === 0) {
    return inserted;
  }

  publishOutlineChanged(deps.sseHub, principal, toDoc, {
    entity: "outline_node",
    action: "updated",
    meta: { rolledOverCount: inserted.length, fromDocumentId },
  });
  deps.onDocumentChanged?.(principal.workspaceId, fromDoc.id);
  deps.onDocumentChanged?.(principal.workspaceId, toDoc.id);
  return inserted;
}

function getBatchOpRequiredScopeAction(
  op: OutlineBatchOperation,
): "append" | "write" | "soft_delete" {
  if (op.op === "create") return "append";
  if (op.op === "delete") return "soft_delete";
  return "write";
}

async function resolveBatchTargetDocumentId(
  deps: OutlineServiceDeps,
  principal: Principal,
  input: BatchOutlineNodesInput | BatchOutlineNodesRequestInput,
): Promise<DocumentId> {
  if (input.documentId) {
    return input.documentId;
  }
  const perOpDocIds = new Set(
    input.operations
      .map((op) => op.documentId)
      .filter((docId): docId is DocumentId => Boolean(docId)),
  );
  if (perOpDocIds.size > 1) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Batch outline operations cannot span multiple documents",
    );
  }
  const singleDocId = perOpDocIds.values().next().value;
  if (singleDocId) {
    return singleDocId;
  }
  for (const op of input.operations) {
    if (op.op !== "create") {
      return resolveOutlineNodeDocumentId(
        deps.repos.outlineRepo,
        principal.workspaceId,
        op.nodeId,
      );
    }
  }
  throw new InkadeError("VALIDATION_ERROR", "documentId is required for outline batch mutation");
}

export async function batchMutateOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  input: BatchOutlineNodesInput | BatchOutlineNodesRequestInput,
  ctx?: ExecutionContext,
): Promise<BatchOutlineNodesResult> {
  const documentId = await resolveBatchTargetDocumentId(deps, principal, input);
  const pendingEvents: PendingOutlineEvent[] = [];

  for (const op of input.operations) {
    if ((op.op === "create" || op.op === "update") && op.embeddedEntity !== undefined) {
      await assertReadableEmbeddedEntity(deps.repos, principal, op.embeddedEntity);
    }
  }

  const batchResult = await deps.repos.tx.runInTx(async () => {
    const [doc, allSpaces] = await Promise.all([
      getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, documentId),
      getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId),
    ]);

    const requiredActions = new Set<"append" | "write" | "soft_delete">();
    for (const op of input.operations) {
      if (op.documentId && op.documentId !== documentId) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Operation targeted document "${op.documentId}", expected "${documentId}"`,
        );
      }
      requiredActions.add(getBatchOpRequiredScopeAction(op));
    }
    for (const action of requiredActions) {
      assertOutlineDocScope(principal, action, doc, allSpaces);
    }

    const authoritativeNodes = await deps.repos.outlineRepo.listOutlineNodes(documentId);
    assertOutlineBatchBaselines(
      documentId,
      input.operations as readonly SyncOutlineBatchOperation[],
      authoritativeNodes,
      doc.version,
    );

    const authoritativeById = new Map(authoritativeNodes.map((node) => [node.id, node]));
    const effectiveOperations = input.operations.filter((op) => {
      if (op.op !== "update") return true;
      const node = authoritativeById.get(op.nodeId);
      if (!node || node.deletedAt !== null) return true;
      const isIdempotent = OUTLINE_CONCURRENT_FIELDS.every((field) => {
        const requested = (op as unknown as Record<string, unknown>)[field];
        if (requested === undefined) return true;
        return (
          canonicalOutlineFieldValue(field, requested) ===
          canonicalOutlineFieldValue(
            field,
            (node as unknown as Record<string, unknown>)[field],
          )
        );
      });
      return !isIdempotent;
    });
    if (effectiveOperations.length === 0) {
      return {
        documentId,
        tempIdMap: {},
        created: [],
        updated: [],
        moved: [],
        deletedIds: [],
        nodes: orderOutlineNodesTree(authoritativeNodes),
      };
    }

    const resolvedOps = await Promise.all(
      effectiveOperations.map(async (op) => {
        if (op.op !== "create" || !op.mirrorOfNodeId) return op;
        const mirrorTarget = op.mirrorOfNodeId;
        if (!mirrorTarget.startsWith("nod_")) return op;
        const sourceMatch = await deps.repos.outlineRepo.findOutlineNodeByIdInWorkspace(
          principal.workspaceId,
          mirrorTarget as OutlineNodeId,
        );
        if (!sourceMatch || sourceMatch.node.deletedAt !== null) return op;
        const sourceDoc = await getActiveOutlineDocOrThrow(
          deps.repos,
          principal.workspaceId,
          sourceMatch.documentId,
        );
        assertOutlineDocScope(principal, "read", sourceDoc, allSpaces);
        return op;
      }),
    );

    const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
    const { result, updatedTransitions } = await batchMutateOutlineWithTransitionsInTx(
      deps.repos,
      principal.workspaceId,
      doc,
      resolvedOps,
      {
        actorType: principal.actorType,
        actorId: principal.actorId,
        batchId: batchCtx?.batchId,
        executionMode: batchCtx?.executionMode,
      },
    );

    let needsLocalNodesRefresh = false;
    for (const op of input.operations) {
      if (op.op !== "update") continue;
      const hasSubstantiveUpdate =
        op.contentMarkdown !== undefined ||
        op.noteMarkdown !== undefined ||
        op.checked !== undefined ||
        op.embeddedEntity !== undefined;
      if (!hasSubstantiveUpdate) continue;
      const transition = updatedTransitions.find((item) => item.updated.id === op.nodeId);
      if (transition) {
        await syncMirrorClusterOp(
          deps,
          principal,
          transition.updated,
          pendingEvents,
          (siblingDoc) => {
            if (siblingDoc.id === doc.id) {
              needsLocalNodesRefresh = true;
            }
          },
        );
      }
    }

    await captureOutlineRevisionAuditOp(
      deps,
      principal,
      doc,
      doc.version,
      `Batch mutate ${effectiveOperations.length} outline op(s) on "${doc.title}"`,
      "outline.batch",
      ctx,
    );

    pendingEvents.push({
      doc,
      entity: "outline_node",
      action: "batch_mutated",
      meta: {
        createdCount: result.created.length,
        updatedCount: result.updated.length,
        movedCount: result.moved.length,
        deletedCount: result.deletedIds.length,
      },
    });
    if (!needsLocalNodesRefresh) return result;
    const refreshedNodes = orderOutlineNodesTree(await deps.repos.outlineRepo.listOutlineNodes(doc.id));
    const refreshedById = new Map(refreshedNodes.map((n) => [n.id, n]));
    return {
      ...result,
      created: result.created.map((n) => refreshedById.get(n.id) ?? n),
      updated: result.updated.map((n) => refreshedById.get(n.id) ?? n),
      nodes: refreshedNodes,
    };
  });

  flushPendingOutlineEvents(deps, principal, pendingEvents);
  await deps.onOutlineWriteWake?.(
    principal,
    await getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, batchResult.documentId),
    ctx,
  );
  return batchResult;
}

export async function restoreRevisionSnapshotOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  targetRevisionId: RevisionId,
  changeSummary?: string,
  options?: { readonly suppressSse?: boolean | undefined },
): Promise<OutlineRevisionRestoreResult> {
  const [doc, allSpaces] = await Promise.all([
    getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, documentId),
    getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId),
  ]);
  assertOutlineDocScope(principal, "write", doc, allSpaces);

  const pendingEvents: PendingOutlineEvent[] = [];
  const restored = await restoreOutlineRevisionInTx(
    deps.repos,
    principal.workspaceId,
    doc,
    targetRevisionId,
    {
      actorType: principal.actorType,
      actorId: principal.actorId,
      changeSummary,
      spaceRepo: deps.repos.spaceRepo,
      scope: principal.scope,
      enforceWriteScope:
        principal.scope.permission !== "admin" || principal.scope.spaceIds !== "*",
      syncMirrorCluster: (node) =>
        syncMirrorClusterOp(deps, principal, node, pendingEvents).then(() => undefined),
    },
  );

  if (!options?.suppressSse) {
    publishOutlineChanged(deps.sseHub, principal, restored.document, {
      entity: "document",
      action: "restored",
      entityId: restored.document.id,
      meta: { version: restored.document.version },
    });
    publishOutlineChanged(deps.sseHub, principal, restored.document, {
      entity: "outline_node",
      action: "restored",
      entityId: restored.document.id,
    });
    flushPendingOutlineEvents(deps, principal, pendingEvents);
  }
  return restored;
}
