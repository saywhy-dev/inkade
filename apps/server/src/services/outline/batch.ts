import {
  InkadeError,
  type BatchOutlineNodesInput,
  type BatchOutlineNodesRequestInput,
  type BatchOutlineNodesResult,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type RevisionId,
  type ScopeAction,
} from "@inkade/core";
import type { OutlineRevisionRestoreResult } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  batchMutateOutlineWithTransitionsInTx,
  restoreOutlineRevisionInTx,
  rolloverUncheckedNodesInTx,
} from "../outline-tx-workflows.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  resolveOutlineNodeDocumentId,
} from "../scope-guard.ts";
import { syncMirrorClusterOp } from "./mirrors.ts";
import { reconcileRecurrenceOnUpdateOp } from "./recurrence.ts";
import {
  captureOutlineRevisionAuditOp,
  flushPendingOutlineEvents,
  getActiveOutlineDocOrThrow,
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

  assertScope(
    principal.scope,
    "read",
    { spaceId: fromDoc.spaceId, kind: fromDoc.kind, tags: fromDoc.tags },
    allSpaces,
  );
  assertScope(
    principal.scope,
    "write",
    { spaceId: toDoc.spaceId, kind: toDoc.kind, tags: toDoc.tags },
    allSpaces,
  );

  const rolled = await rolloverUncheckedNodesInTx(
    deps.repos,
    principal.workspaceId,
    fromDoc,
    toDoc,
    { actorType: principal.actorType, actorId: principal.actorId },
  );

  if (rolled.length > 0) {
    await captureOutlineRevisionAuditOp(
      deps,
      principal,
      toDoc,
      toDoc.version,
      `Rolled over ${rolled.length} nodes into "${toDoc.title}"`,
      "outline.rollover",
    );
  }

  publishDocumentEntityChanged(deps.sseHub, principal, toDoc, {
    entity: "outline",
    action: "rolled_over",
    entityId: toDoc.id,
    relatedDocumentId: fromDocumentId,
  });

  return rolled;
}

async function resolveBatchTargetDocumentId(
  deps: OutlineServiceDeps,
  principal: Principal,
  input: BatchOutlineNodesInput | BatchOutlineNodesRequestInput,
): Promise<DocumentId> {
  if (input.documentId) return input.documentId;
  const explicitDocIds = [
    ...new Set(
      input.operations
        .map((op) => op.documentId)
        .filter((id): id is DocumentId => typeof id === "string" && id.length > 0),
    ),
  ];
  if (explicitDocIds.length === 1) {
    const onlyDocId = explicitDocIds[0];
    if (onlyDocId) return onlyDocId;
  }
  if (explicitDocIds.length > 1) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "All operations in a batch must target a single documentId",
    );
  }
  for (const op of input.operations) {
    if (op.op !== "create") {
      return resolveOutlineNodeDocumentId(deps.repos.outlineRepo, principal.workspaceId, op.nodeId);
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

  const batchResult = await deps.repos.tx.runInTx(async () => {
    const [doc, allSpaces] = await Promise.all([
      getActiveOutlineDocOrThrow(deps.repos, principal.workspaceId, documentId),
      getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId),
    ]);

    const requiredActions = new Set<ScopeAction>();
    for (const op of input.operations) {
      if (op.op === "delete") requiredActions.add("soft_delete");
      else if (op.op === "update" || op.op === "move") requiredActions.add("write");
      else requiredActions.add("append");
    }
    for (const action of requiredActions) {
      assertScope(
        principal.scope,
        action,
        { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
        allSpaces,
      );
    }

    const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
    const { result: initialResult, updatedTransitions } =
      await batchMutateOutlineWithTransitionsInTx(
        deps.repos,
        principal.workspaceId,
        doc,
        input.operations,
        {
          actorType: principal.kind === "token" ? "agent" : "human",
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
      `Batch mutated outline (${input.operations.length} ops)`,
      "outline.batch_mutate",
      ctx,
    );

    const extraCreated: OutlineNode[] = [];
    const extraDeletedIds: OutlineNodeId[] = [];
    const updatedOverrides = new Map<OutlineNodeId, OutlineNode>();
    const initialNodeIds = new Set(initialResult.nodes.map((n) => n.id));
    let needsLocalNodesRefresh = false;

    for (const transition of updatedTransitions) {
      const reconciled = await reconcileRecurrenceOnUpdateOp(
        deps,
        principal,
        doc,
        transition.previous,
        transition.updated,
        allSpaces,
        pendingEvents,
      );
      if (reconciled.node !== transition.updated) {
        updatedOverrides.set(reconciled.node.id, reconciled.node);
        needsLocalNodesRefresh = true;
      }
      if (reconciled.spawnedNextNode && reconciled.spawnedNextNode.documentId === doc.id) {
        extraCreated.push(reconciled.spawnedNextNode);
        needsLocalNodesRefresh = true;
      }
      if (
        reconciled.deletedSpawnedNodeId &&
        initialNodeIds.has(reconciled.deletedSpawnedNodeId)
      ) {
        extraDeletedIds.push(reconciled.deletedSpawnedNodeId);
        needsLocalNodesRefresh = true;
      }
    }

    const reconciledUpdated = initialResult.updated.map(
      (node) => updatedOverrides.get(node.id) ?? node,
    );
    for (const node of [...initialResult.created, ...reconciledUpdated]) {
      if (await syncMirrorClusterOp(deps, principal, node, doc.id, pendingEvents)) {
        needsLocalNodesRefresh = true;
      }
    }

    pendingEvents.push({
      doc,
      payload: {
        entity: "outline",
        action: "batch_mutated",
        entityId: initialResult.documentId,
        relatedDocumentId: doc.id,
      },
    });

    if (!needsLocalNodesRefresh) return initialResult;

    const refreshedNodes = await deps.repos.outlineRepo.listOutlineNodes(doc.id);
    const refreshedById = new Map(refreshedNodes.map((n) => [n.id, n]));
    return {
      ...initialResult,
      created: [...initialResult.created, ...extraCreated],
      updated: reconciledUpdated.map((node) => refreshedById.get(node.id) ?? node),
      deletedIds: [...initialResult.deletedIds, ...extraDeletedIds],
      nodes: refreshedNodes,
    };
  });

  flushPendingOutlineEvents(deps, principal, pendingEvents);
  await deps.wakeService?.claimUnownedForDocumentWrite(
    principal,
    batchResult.documentId,
    ctx?.bridgeContext,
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
  assertScope(
    principal.scope,
    "write",
    { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
    allSpaces,
  );

  const syncedMirrors: Array<{ readonly siblingDoc: DocumentRecord; readonly syncedNode: OutlineNode }> =
    [];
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
      enforceWriteScope: principal.scope.permission !== "admin" || principal.scope.spaceIds !== "*",
      onMirrorSynced: (siblingDoc, syncedNode) => {
        syncedMirrors.push({ siblingDoc, syncedNode });
      },
    },
  );

  if (!options?.suppressSse) {
    publishDocumentEntityChanged(deps.sseHub, principal, restored.document, {
      entity: "document",
      action: "updated",
      entityId: restored.document.id,
    });
    publishDocumentEntityChanged(deps.sseHub, principal, restored.document, {
      entity: "outline",
      action: "batch_mutated",
      entityId: restored.document.id,
      relatedDocumentId: restored.document.id,
    });
    deps.onDocumentChanged?.(principal.workspaceId, restored.document.id);
    for (const { siblingDoc, syncedNode } of syncedMirrors) {
      publishDocumentEntityChanged(deps.sseHub, principal, siblingDoc, {
        entity: "outline",
        action: "updated",
        entityId: syncedNode.id,
        relatedDocumentId: siblingDoc.id,
      });
      deps.onDocumentChanged?.(principal.workspaceId, siblingDoc.id);
    }
  }

  return restored;
}
