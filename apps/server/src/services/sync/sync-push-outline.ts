import { ID_PREFIXES, InkadeError, SYNC_OP_NAMES, CORE_ENTITY_TYPES, SYNC_MUTATION_STATUSES } from "@inkade/core";
import { assertOutlineNodeLimits } from "@inkade/core/validators";
import { OutlineBaselineConflictError, assertOutlineBatchBaselines } from "../outline/baseline-conflict.ts";
import {
  assertIsOutlineDocument,
  assertMergedOutlineDocumentLimits,
  buildNextOutlineNodesForBatch,
} from "../outline/types.ts";
import type { Principal } from "../../types.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import {
  assertDocumentScopeAccess,
  assertSyncDeterministicId,
  resolveSyncActorMeta,
} from "./sync-push-document-helpers.ts";
import { assertOutlineInlineTagsForWrite } from "../../application/pre-write-guards.ts";
import type {
  SyncOpHandledResult,
  SyncOutlineOp,
  SyncPushServiceDeps,
} from "./sync-push-entity-types.ts";
import {
  assertOutlineEmbeddedEntityReadable,
  loadDocumentNodeMap,
  reconcileOutlineCommentAnchors,
  recordOutlineDocumentSyncChange,
} from "./sync-push-outline-helpers.ts";
import {
  executeOutlineCreateOp,
  executeOutlineDeleteOp,
  executeOutlineMoveOp,
  executeOutlineUpdateOp,
} from "./sync-push-outline-ops.ts";
import { reconcileInlineBlobRefsInTx } from "../inline-blob-refs.ts";
import { syncInlineRefsKey } from "./sync-push-inline-refs.ts";

export type { SyncOutlineOp };

async function handleOutlineBatch(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: Extract<SyncOutlineOp, { op: "outline.batch" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.kernel.proseTree.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Outline document not found: ${op.entityId}`);
  }
  const requiredAction = op.operations.every((subOp) => subOp.op === "create")
    ? "append"
    : "write";
  const spaces = await assertDocumentScopeAccess(
    deps.kernel,
    workspaceId,
    principal,
    doc,
    requiredAction,
  );
  assertIsOutlineDocument(doc);

  if (doc.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${doc.id}" is in trash and must be restored before updating`,
    );
  }

  await deps.kernel.proseTree.ensureOutlineBaselineRevision(doc);
  const warnings: string[] = [];
  let mutatedCount = 0;
  const nodeMap = await loadDocumentNodeMap(deps.kernel, doc.id);
  for (const subOp of op.operations) {
    if (subOp.op === "create") {
      assertOutlineInlineTagsForWrite(principal, "append", doc, spaces, [
        subOp.contentMarkdown,
        subOp.noteMarkdown,
      ]);
      continue;
    }
    if (subOp.op !== "update") continue;
    const existing = nodeMap.get(subOp.nodeId);
    assertOutlineInlineTagsForWrite(principal, "write", doc, spaces, [
      subOp.contentMarkdown ?? existing?.contentMarkdown,
      subOp.noteMarkdown ?? existing?.noteMarkdown,
    ]);
  }

  try {
    assertOutlineBatchBaselines(doc.id, op.operations, [...nodeMap.values()], doc.version);
  } catch (err) {
    if (!(err instanceof OutlineBaselineConflictError)) throw err;
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Conflict,
      conflict: err.detail,
      canonicalEntityId: doc.id,
      canonicalDocumentId: doc.id,
      newVersion: doc.version,
      entity: doc,
      mutated: false,
    };
  }

  for (const subOp of op.operations) {
    if (subOp.op === "create" || subOp.op === "update") {
      assertOutlineNodeLimits({
        contentMarkdown: subOp.contentMarkdown,
        noteMarkdown: subOp.noteMarkdown,
      });
    }
  }
  assertMergedOutlineDocumentLimits(
    doc,
    buildNextOutlineNodesForBatch([...nodeMap.values()], op.operations, {
      skipExistingCreateIds: true,
      resurrectSubstantiveUpdates: true,
    }),
  );

  for (const subOp of op.operations) {
    let opMutated = false;
    switch (subOp.op) {
      case "create":
        opMutated = await executeOutlineCreateOp(
          deps,
          principal,
          doc.id,
          spaces,
          subOp,
          warnings,
          nodeMap,
          doc.spaceId,
        );
        break;
      case "move":
        opMutated = await executeOutlineMoveOp(deps, principal, doc.id, subOp, warnings, nodeMap);
        break;
      case "delete":
        opMutated = await executeOutlineDeleteOp(deps, principal, doc.id, subOp, nodeMap);
        break;
      case "update":
        opMutated = await executeOutlineUpdateOp(
          deps,
          principal,
          doc,
          spaces,
          subOp,
          warnings,
          nodeMap,
          doc.spaceId,
        );
        break;
    }
    if (opMutated) mutatedCount += 1;
  }

  if (mutatedCount > 0) {
    const liveNodesAfter = [...nodeMap.values()].filter((node) => node.deletedAt === null);
    assertMergedOutlineDocumentLimits(doc, liveNodesAfter);
  }

  let latestDoc = await deps.kernel.proseTree.getDocumentById(workspaceId, doc.id);
  if (mutatedCount > 0 && latestDoc) {
    const { actorType, actorId } = resolveSyncActorMeta(principal);
    await deps.kernel.proseTree.recordOutlinePostMutationRevision({
      documentId: doc.id,
      currentVersion: latestDoc.version,
      actorType,
      actorId,
      changeSummary: "offline_outline_batch",
      ts: new Date().toISOString(),
    });
    latestDoc = await deps.kernel.proseTree.getDocumentById(workspaceId, doc.id);
    if (latestDoc) {
      await reconcileOutlineCommentAnchors(
        deps.kernel,
        workspaceId,
        latestDoc.id,
        op.operations,
        nodeMap,
      );
      await recordOutlineDocumentSyncChange(deps, latestDoc);
    }
  }

  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: doc.id,
    canonicalDocumentId: doc.id,
    newVersion: latestDoc?.version ?? doc.version,
    entity: latestDoc ?? doc,
    ...(warnings.length > 0 ? { warnings } : {}),
    mutated: mutatedCount > 0,
  };
}

async function handleDailyAppend(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: Extract<SyncOutlineOp, { op: "daily.append" }>,
  execCtx: ExecutionContext,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(ID_PREFIXES.outlineNode, op.nodeId, "daily.append");
  await assertOutlineEmbeddedEntityReadable(deps, principal, op.input.embeddedEntity);

  // The Daily document may be created by this call: its SSE + reindex must ride the sync batch's
  // post-commit queue instead of firing inside the mutation transaction.
  const dailyView = await deps.outlineService.getOrCreateDailyOutline(principal, op.date, execCtx);
  const dailyDoc = dailyView.document;
  const spaces = await assertDocumentScopeAccess(
    deps.kernel,
    workspaceId,
    principal,
    dailyDoc,
    "append",
  );
  assertIsOutlineDocument(dailyDoc);
  assertOutlineInlineTagsForWrite(principal, "append", dailyDoc, spaces, [
    op.input.contentMarkdown,
    op.input.noteMarkdown,
  ]);

  const existingNode = await deps.kernel.proseTree.getOutlineNodeById(dailyDoc.id, op.nodeId);
  if (existingNode) {
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: dailyDoc.id,
      canonicalDocumentId: dailyDoc.id,
      newVersion: dailyDoc.version,
      entity: dailyDoc,
      mutated: false,
    };
  }

  assertOutlineNodeLimits({
    contentMarkdown: op.input.contentMarkdown,
    noteMarkdown: op.input.noteMarkdown,
  });
  const existingDailyNodes = await deps.kernel.proseTree.listOutlineNodes(dailyDoc.id);
  assertMergedOutlineDocumentLimits(dailyDoc, [
    ...existingDailyNodes
      .filter((node) => node.deletedAt === null)
      .map((node) => ({
        contentMarkdown: node.contentMarkdown,
        noteMarkdown: node.noteMarkdown,
      })),
    {
      contentMarkdown: op.input.contentMarkdown,
      noteMarkdown: op.input.noteMarkdown,
    },
  ]);

  await deps.kernel.proseTree.ensureOutlineBaselineRevision(dailyDoc);
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  await deps.kernel.proseTree.createOutlineNode(
    workspaceId,
    {
      documentId: dailyDoc.id,
      parentNodeId: op.input.parentNodeId ?? null,
      contentMarkdown: op.input.contentMarkdown,
      noteMarkdown: op.input.noteMarkdown,
      collapsed: op.input.collapsed ?? false,
      checked: op.input.checked ?? null,
      ...(op.input.orderKey !== undefined ? { orderKey: op.input.orderKey } : {}),
      ...(op.input.embeddedEntity !== undefined ? { embeddedEntity: op.input.embeddedEntity } : {}),
    },
    { id: op.nodeId, actorType, actorId, recordRevision: true },
  );
  const dailyRefs = deps.preparedInlineRefs?.get(
    syncInlineRefsKey("outline_node", op.nodeId),
  );
  if (dailyRefs) {
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId,
      objectType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      objectId: op.nodeId,
      prepared: dailyRefs,
      spaceId: dailyDoc.spaceId,
    });
  }

  const refreshed = await deps.kernel.proseTree.getDocumentById(workspaceId, dailyDoc.id);
  if (refreshed) {
    await recordOutlineDocumentSyncChange(deps, refreshed);
  }
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: dailyDoc.id,
    canonicalDocumentId: dailyDoc.id,
    newVersion: refreshed?.version ?? dailyDoc.version,
    entity: refreshed ?? dailyDoc,
    mutated: true,
  };
}

export async function handleOutlineSyncOp(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: SyncOutlineOp,
  execCtx: ExecutionContext,
): Promise<SyncOpHandledResult> {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.OutlineBatch:
      return handleOutlineBatch(deps, principal, op);
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return handleDailyAppend(deps, principal, op, execCtx);
  }
}
