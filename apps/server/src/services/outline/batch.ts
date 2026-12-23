import {
  canonicalOutlineFieldValue,
  DOCUMENT_KINDS,
  InkadeError,
  OUTLINE_CONCURRENT_FIELDS,
  SCOPE_ACTIONS,
  TOKEN_PERMISSIONS,
  type BatchOutlineNodesInput,
  type BatchOutlineNodesRequestInput,
  type BatchOutlineNodesResult,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type RevisionId,
  type ScopeAction,
  type SyncOutlineBatchOperation,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { assertOutlineNodeLimits } from "@inkade/core/validators";
import type { OutlineRevisionRestoreResult } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  batchMutateOutlineWithTransitionsInTx,
  restoreOutlineRevisionInTx,
  rolloverUncheckedNodesInTx,
} from "../outline-tx-workflows.ts";
import { assertOutlineBatchBaselines } from "./baseline-conflict.ts";
import { collectRolloverOutlineNodes, orderOutlineNodesTree } from "./tx-helpers.ts";
import {
  getAllWorkspaceSpaces,
  resolveOutlineNodeDocumentId,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import {
  prepareInlineBlobRefs,
  type PreparedInlineBlobRefs,
} from "../inline-blob-refs.ts";
import { resolveCanonicalMirrorSource, syncMirrorClusterOp } from "./mirrors.ts";
import {
  assertIsOutlineDocument,
  assertMergedOutlineDocumentLimits,
  assertOutlineDocScope,
  assertOutlineInlineTagsAllowed,
  assertReadableEmbeddedEntity,
  buildNextOutlineNodesForBatch,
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
  ctx?: ExecutionContext,
): Promise<readonly OutlineNode[]> {
  const [fromDoc, toDoc, allSpaces] = await Promise.all([
    getActiveOutlineDocOrThrow(deps.kernel, principal.workspaceId, fromDocumentId),
    getActiveOutlineDocOrThrow(deps.kernel, principal.workspaceId, toDocumentId),
    getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
  ]);

  assertOutlineDocScope(principal, "read", fromDoc, allSpaces);
  assertOutlineDocScope(principal, "write", toDoc, allSpaces);
  assertIsOutlineDocument(fromDoc);
  assertIsOutlineDocument(toDoc);

  const sourceNodes = await deps.kernel.proseTree.listOutlineNodes(fromDoc.id);
  const { orderedSources } = collectRolloverOutlineNodes(sourceNodes);
  for (const node of sourceNodes) {
    if (node.deletedAt !== null || node.checked !== false) continue;
    assertOutlineInlineTagsAllowed(principal, "write", toDoc, allSpaces, [
      node.contentMarkdown,
      node.noteMarkdown,
    ]);
  }
  if (orderedSources.length > 0 && fromDoc.id !== toDoc.id && toDoc.kind === DOCUMENT_KINDS.byKey.Outline) {
    for (const node of orderedSources) {
      assertOutlineNodeLimits({
        contentMarkdown: node.contentMarkdown,
        noteMarkdown: node.noteMarkdown,
      });
    }
    const existingTargetNodes = await deps.kernel.proseTree.listOutlineNodes(toDoc.id);
    assertMergedOutlineDocumentLimits(toDoc, [
      ...existingTargetNodes
        .filter((node) => node.deletedAt === null)
        .map((node) => ({
          contentMarkdown: node.contentMarkdown,
          noteMarkdown: node.noteMarkdown,
        })),
      ...orderedSources.map((node) => ({
        contentMarkdown: node.contentMarkdown,
        noteMarkdown: node.noteMarkdown,
      })),
    ]);
  }

  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  const inserted = await deps.kernel.tx.runInTx(async () => {
    const rolled = await rolloverUncheckedNodesInTx(
      deps.kernel,
      principal.workspaceId,
      fromDoc,
      toDoc,
      {
        actorType: principal.actorType,
        actorId: principal.actorId,
        ...(batchCtx?.batchId !== undefined ? { batchId: batchCtx.batchId } : {}),
        ...(batchCtx?.executionMode !== undefined
          ? { executionMode: batchCtx.executionMode }
          : {}),
      },
    );
    if (rolled.length > 0) {
      await captureOutlineRevisionAuditOp(
        deps,
        principal,
        toDoc,
        toDoc.version,
        `Rollover ${rolled.length} unchecked outline node(s) from "${fromDoc.title}" to "${toDoc.title}"`,
        "outline.rollover",
        ctx,
      );
    }
    return rolled;
  });

  if (inserted.length === 0) {
    return inserted;
  }

  const publishRollover = (): void => {
    publishOutlineChanged(deps.sseHub, principal, toDoc, {
      entity: CORE_ENTITY_TYPES.byKey.OutlineNode,
      action: "updated",
      meta: { rolledOverCount: inserted.length, fromDocumentId },
    });
  };
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    if (!ctx?.suppressSse) postCommit.enqueueSse(publishRollover);
    postCommit.enqueueDocumentIndex(principal.workspaceId, fromDoc.id);
    postCommit.enqueueDocumentIndex(principal.workspaceId, toDoc.id);
    return inserted;
  }
  publishRollover();
  deps.onDocumentChanged?.(principal.workspaceId, fromDoc.id);
  deps.onDocumentChanged?.(principal.workspaceId, toDoc.id);
  return inserted;
}

type OutlineBatchScopeAction =
  | Extract<ScopeAction, "append">
  | Extract<ScopeAction, "write">
  | Extract<ScopeAction, "soft_delete">;

function getBatchOpRequiredScopeAction(
  op: OutlineBatchOperation,
): OutlineBatchScopeAction {
  if (op.op === "create") return SCOPE_ACTIONS.byKey.Append;
  if (op.op === "delete") return SCOPE_ACTIONS.byKey.SoftDelete;
  return SCOPE_ACTIONS.byKey.Write;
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
        deps.kernel,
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
      await assertReadableEmbeddedEntity(deps.kernel, principal, op.embeddedEntity);
    }
  }

  const batchResult = await deps.kernel.tx.runInTx(async () => {
    const [doc, allSpaces] = await Promise.all([
      getActiveOutlineDocOrThrow(deps.kernel, principal.workspaceId, documentId),
      getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
    ]);

    const requiredActions = new Set<OutlineBatchScopeAction>();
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
    assertIsOutlineDocument(doc);

    const authoritativeNodes = await deps.kernel.proseTree.listOutlineNodes(documentId);
    assertOutlineBatchBaselines(
      documentId,
      input.operations as readonly SyncOutlineBatchOperation[],
      authoritativeNodes,
      doc.version,
    );

    const authoritativeById = new Map(authoritativeNodes.map((node) => [node.id, node]));
    for (const op of input.operations) {
      if (op.op === "create") {
        assertOutlineNodeLimits({
          contentMarkdown: op.contentMarkdown,
          noteMarkdown: op.noteMarkdown,
        });
        assertOutlineInlineTagsAllowed(principal, "append", doc, allSpaces, [
          op.contentMarkdown,
          op.noteMarkdown,
        ]);
        continue;
      }
      if (op.op !== "update") continue;
      assertOutlineNodeLimits({
        contentMarkdown: op.contentMarkdown,
        noteMarkdown: op.noteMarkdown,
      });
      const authoritative = authoritativeById.get(op.nodeId);
      assertOutlineInlineTagsAllowed(principal, "write", doc, allSpaces, [
        op.contentMarkdown ?? authoritative?.contentMarkdown,
        op.noteMarkdown ?? authoritative?.noteMarkdown,
      ]);
    }
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
      assertMergedOutlineDocumentLimits(
        doc,
        buildNextOutlineNodesForBatch(authoritativeNodes, input.operations),
      );
    }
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
        if ((op.op !== "create" && op.op !== "update") || !op.mirrorOfNodeId) return op;
        const mirrorTarget = op.mirrorOfNodeId;
        if (!mirrorTarget.startsWith("nod_")) return op;
        const sourceMatch = await deps.kernel.proseTree.findOutlineNodeByIdInWorkspace(
          principal.workspaceId,
          mirrorTarget as OutlineNodeId,
        );
        if (!sourceMatch || sourceMatch.node.deletedAt !== null) return op;
        const sourceDoc = await deps.kernel.proseTree.getDocumentById(
          principal.workspaceId,
          sourceMatch.documentId,
        );
        if (!sourceDoc || sourceDoc.trashedAt !== null) {
          throw new InkadeError("NOT_FOUND", `Outline node "${mirrorTarget}" not found`);
        }
        assertOutlineDocScope(principal, "read", sourceDoc, allSpaces);
        assertIsOutlineDocument(sourceDoc);
        if (op.op === "update" && sourceMatch.node.mirrorOfNodeId) {
          const canonical = await resolveCanonicalMirrorSource(
            deps.kernel,
            principal.workspaceId,
            mirrorTarget as OutlineNodeId,
            new Set([op.nodeId]),
          );
          if (canonical.documentId !== sourceMatch.documentId) {
            const canonicalDoc = await deps.kernel.proseTree.getDocumentById(
              principal.workspaceId,
              canonical.documentId,
            );
            if (!canonicalDoc || canonicalDoc.trashedAt !== null) {
              throw new InkadeError("NOT_FOUND", `Outline node "${mirrorTarget}" not found`);
            }
            assertOutlineDocScope(principal, "read", canonicalDoc, allSpaces);
            assertIsOutlineDocument(canonicalDoc);
          }
        }
        return op;
      }),
    );

    const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
    const { result, updatedTransitions } = await batchMutateOutlineWithTransitionsInTx(
      deps.kernel,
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
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
      assertMergedOutlineDocumentLimits(doc, result.nodes);
    }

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
      entity: CORE_ENTITY_TYPES.byKey.OutlineNode,
      action: "batch_mutated",
      meta: {
        createdCount: result.created.length,
        updatedCount: result.updated.length,
        movedCount: result.moved.length,
        deletedCount: result.deletedIds.length,
      },
    });
    if (!needsLocalNodesRefresh) return result;
    const refreshedNodes = orderOutlineNodesTree(await deps.kernel.proseTree.listOutlineNodes(doc.id));
    const refreshedById = new Map(refreshedNodes.map((n) => [n.id, n]));
    return {
      ...result,
      created: result.created.map((n) => refreshedById.get(n.id) ?? n),
      updated: result.updated.map((n) => refreshedById.get(n.id) ?? n),
      nodes: refreshedNodes,
    };
  });

  flushPendingOutlineEvents(deps, principal, pendingEvents, ctx);
  await deps.onOutlineWriteWake?.(
    principal,
    await getActiveOutlineDocOrThrow(deps.kernel, principal.workspaceId, batchResult.documentId),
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
  options?: {
    readonly suppressSse?: boolean | undefined;
    readonly expectedVersion?: number | undefined;
    /** Outermost pipeline context; forwarded by `DocumentService.restoreRevision` for outline docs. */
    readonly ctx?: ExecutionContext | undefined;
  },
  ctx?: ExecutionContext,
): Promise<OutlineRevisionRestoreResult> {
  const [doc, allSpaces] = await Promise.all([
    getActiveOutlineDocOrThrow(deps.kernel, principal.workspaceId, documentId),
    getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
  ]);
  assertOutlineDocScope(principal, "write", doc, allSpaces);
  assertIsOutlineDocument(doc);

  const pendingEvents: PendingOutlineEvent[] = [];
  const targetRevision = await deps.kernel.proseTree.getRevisionById(targetRevisionId);
  const preparedInlineRefsByNodeId = new Map<string, PreparedInlineBlobRefs>();
  if (
    targetRevision &&
    targetRevision.documentId === doc.id &&
    targetRevision.outlineSnapshot
  ) {
    for (const snap of targetRevision.outlineSnapshot) {
      if (preparedInlineRefsByNodeId.has(snap.id)) continue;
      preparedInlineRefsByNodeId.set(
        snap.id,
        await prepareInlineBlobRefs(
          deps.kernel,
          principal,
          [snap.contentMarkdown ?? "", snap.noteMarkdown ?? ""],
          allSpaces,
        ),
      );
    }
  }
  const restored = await restoreOutlineRevisionInTx(
    deps.kernel,
    principal.workspaceId,
    doc,
    targetRevisionId,
    {
      actorType: principal.actorType,
      actorId: principal.actorId,
      changeSummary,
      ...(options?.expectedVersion !== undefined ? { expectedVersion: options.expectedVersion } : {}),
      scope: principal.scope,
      enforceWriteScope:
        principal.scope.permission !== TOKEN_PERMISSIONS.byKey.Admin || principal.scope.spaceIds !== "*",
      preparedInlineRefsByNodeId,
      callerActorKey: resolvePrincipalActorKey(principal),
      syncMirrorCluster: (node) =>
        syncMirrorClusterOp(deps, principal, node, pendingEvents).then(() => undefined),
    },
  );

  const effectiveCtx = ctx ?? options?.ctx;
  const suppressSse = options?.suppressSse === true || effectiveCtx?.suppressSse === true;
  if (!suppressSse) {
    flushPendingOutlineEvents(
      deps,
      principal,
      [
        {
          doc: restored.document,
          entity: CORE_ENTITY_TYPES.byKey.Document,
          action: "restored",
          entityId: restored.document.id,
          meta: { version: restored.document.version },
          notifyDocumentChanged: false,
        },
        {
          doc: restored.document,
          entity: CORE_ENTITY_TYPES.byKey.OutlineNode,
          action: "restored",
          entityId: restored.document.id,
          notifyDocumentChanged: false,
        },
        ...pendingEvents,
      ],
      effectiveCtx,
    );
    // The restored document itself is reindexed exactly like any other document write.
    const postCommit = effectiveCtx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueDocumentIndex(principal.workspaceId, restored.document.id);
    } else {
      deps.onDocumentChanged?.(principal.workspaceId, restored.document.id);
    }
  }
  return restored;
}
