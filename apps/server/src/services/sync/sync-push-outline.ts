import { ID_PREFIXES, InkadeError, type SyncMutationOp } from "@inkade/core";
import { OutlineBaselineConflictError, assertOutlineBatchBaselines } from "../outline/baseline-conflict.ts";
import type { Principal } from "../../types.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  assertDocumentScopeAccess,
  assertSyncDeterministicId,
  resolveSyncActorMeta,
} from "./sync-push-document-helpers.ts";
import type { SyncOpHandledResult, SyncPushServiceDeps } from "./sync-push-entity-types.ts";
import {
  assertOutlineEmbeddedEntityReadable,
  loadDocumentNodeMap,
  recordOutlineDocumentSyncChange,
} from "./sync-push-outline-helpers.ts";
import {
  executeOutlineCreateOp,
  executeOutlineDeleteOp,
  executeOutlineMoveOp,
  executeOutlineUpdateOp,
} from "./sync-push-outline-ops.ts";

export type SyncOutlineOp = Extract<
  SyncMutationOp,
  { kind: "outline.batch" | "daily.append" }
>;

async function handleOutlineBatch(
  deps: SyncPushServiceDeps,
  principal: Principal,
  op: Extract<SyncOutlineOp, { kind: "outline.batch" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.entityId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Outline document not found: ${op.entityId}`);
  }
  const requiredAction = op.operations.every((subOp) => subOp.op === "create")
    ? "append"
    : "write";
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, requiredAction);

  if (doc.kind !== "outline") {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Document ${doc.id} is not an outline (kind: ${doc.kind})`,
    );
  }

  if (doc.trashedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      `Document "${doc.id}" is in trash and must be restored before updating`,
    );
  }

  await deps.revisionRepo.ensureOutlineBaselineRevision(doc);
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  const warnings: string[] = [];
  let mutatedCount = 0;
  const nodeMap = await loadDocumentNodeMap(deps.outlineRepo, doc.id);

  try {
    assertOutlineBatchBaselines(doc.id, op.operations, [...nodeMap.values()], doc.version);
  } catch (err) {
    if (!(err instanceof OutlineBaselineConflictError)) throw err;
    return {
      status: "conflict",
      conflict: err.detail,
      canonicalEntityId: doc.id,
      canonicalDocumentId: doc.id,
      newVersion: doc.version,
      entity: doc,
      mutated: false,
    };
  }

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
        );
        break;
    }
    if (opMutated) mutatedCount += 1;
  }

  let latestDoc = await deps.documentRepo.getDocumentById(workspaceId, doc.id);
  if (mutatedCount > 0 && latestDoc) {
    const { actorType, actorId } = resolveSyncActorMeta(principal);
    await deps.revisionRepo.recordOutlinePostMutationRevision({
      documentId: doc.id,
      currentVersion: latestDoc.version,
      actorType,
      actorId,
      changeSummary: "offline_outline_batch",
      ts: new Date().toISOString(),
    });
    latestDoc = await deps.documentRepo.getDocumentById(workspaceId, doc.id);
    if (latestDoc) {
      await recordOutlineDocumentSyncChange(deps, latestDoc);
    }
  }

  return {
    status: "applied",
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
  op: Extract<SyncOutlineOp, { kind: "daily.append" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(ID_PREFIXES.outlineNode, op.nodeId, "daily.append");
  await assertOutlineEmbeddedEntityReadable(deps, principal, op.input.embeddedEntity);

  const dailyView = await deps.outlineService.getOrCreateDailyOutline(principal, op.date);
  const dailyDoc = dailyView.document;
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, dailyDoc, "append");

  const existingNode = await deps.outlineRepo.getOutlineNodeById(dailyDoc.id, op.nodeId);
  if (existingNode) {
    return {
      status: "applied",
      canonicalEntityId: dailyDoc.id,
      canonicalDocumentId: dailyDoc.id,
      newVersion: dailyDoc.version,
      entity: dailyDoc,
      mutated: false,
    };
  }

  await deps.revisionRepo.ensureOutlineBaselineRevision(dailyDoc);
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  await deps.outlineRepo.createOutlineNode(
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

  const refreshed = await deps.documentRepo.getDocumentById(workspaceId, dailyDoc.id);
  if (refreshed) {
    await recordOutlineDocumentSyncChange(deps, refreshed);
  }
  return {
    status: "applied",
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
): Promise<SyncOpHandledResult> {
  switch (op.kind) {
    case "outline.batch":
      return handleOutlineBatch(deps, principal, op);
    case "daily.append":
      return handleDailyAppend(deps, principal, op);
  }
}
