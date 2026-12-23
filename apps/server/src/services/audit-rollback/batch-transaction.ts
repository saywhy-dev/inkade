import {
  CORE_ENTITY_TYPES,
  type AuditLogId,
  type BatchRollbackItemResult,
  type BatchRollbackResult,
  type DocumentId,
  type SpaceId,
  EXECUTION_MODES,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { PurgedDocumentResources } from "../document-service.ts";
import { recordRollbackAuditAndMarkReversed } from "./audit-stamp.ts";
import type {
  AuditRollbackServiceDeps,
  BatchDocRollbackContext,
  BatchEntityRollbackContext,
  BatchRollbackPlan,
  BatchRollbackTxOutcome,
  PendingSseEvent,
} from "./contracts.ts";
import { applyEntityUndoInTx, inspectAndAuthorizeEntityUndo } from "./entity-restore.ts";
import {
  auditRolledBackEvent,
  documentChangedEvent,
  outlineBatchMutatedEvent,
} from "./events.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";
import { purgeCreatedDocumentInTx, trashCreatedDocumentInTx } from "./purge.ts";
import { restoreOneDocumentInTx } from "./restore.ts";
import { rollbackCreatedSpacesInTx } from "./space-entries.ts";

interface BatchDocEffects {
  readonly purged?: PurgedDocumentResources | undefined;
  readonly item?: BatchRollbackItemResult | undefined;
  readonly events: readonly PendingSseEvent[];
  readonly trashedDocumentId?: DocumentId | undefined;
  readonly deletedDocumentId?: DocumentId | undefined;
  readonly changedDocumentId?: DocumentId | undefined;
  readonly rollbackAuditId: AuditLogId;
}

async function rollbackOneBatchDocument(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  suppressedCtx: ExecutionContext | undefined,
  batchId: string,
  ctx: BatchDocRollbackContext,
): Promise<BatchDocEffects | null> {
  if (ctx.isCreatedImport) {
    const target = { entityType: "document" as const, entityId: ctx.doc.id };
    if (ctx.purgeCreated) {
      const purgedOutcome = await purgeCreatedDocumentInTx(deps, principal, execCtx, {
        action: "audit.batch_rollback",
        resource: `audit-batch:${batchId}`,
        summary: `Batch-undid created document "${ctx.doc.title}" (removed)`,
        doc: ctx.doc,
        reversedAuditIds: ctx.docBatchAuditIds,
        reversedRevisionIds: ctx.docBatchAfterRevIds,
      });
      const rolledEvent = auditRolledBackEvent(
        { spaceId: ctx.doc.spaceId, target, tags: ctx.doc.tags },
        principal,
        {
          restoredRevisionId: null,
          restoredVersion: null,
          rollbackAuditLog: purgedOutcome.rollbackAuditLog,
          affectedAuditIds: [],
        },
      );
      return {
        purged: purgedOutcome.purged,
        events: [purgedOutcome.event, rolledEvent],
        deletedDocumentId: ctx.doc.id,
        rollbackAuditId: purgedOutcome.rollbackAuditLog.id,
      };
    }

    const trashedOutcome = await trashCreatedDocumentInTx(deps, principal, execCtx, {
      action: "audit.batch_rollback",
      resource: `audit-batch:${batchId}`,
      summary: `Batch-undid created document "${ctx.doc.title}" (moved to trash)`,
      doc: ctx.doc,
      reversedAuditIds: ctx.docBatchAuditIds,
      reversedRevisionIds: ctx.docBatchAfterRevIds,
    });
    const rolledEvent = auditRolledBackEvent(
      { spaceId: trashedOutcome.trashedDoc.spaceId, target, tags: trashedOutcome.trashedDoc.tags },
      principal,
      {
        restoredRevisionId: null,
        restoredVersion: trashedOutcome.trashedDoc.version,
        rollbackAuditLog: trashedOutcome.rollbackAuditLog,
        affectedAuditIds: [],
      },
    );
    return {
      events: [trashedOutcome.event, rolledEvent],
      trashedDocumentId: trashedOutcome.trashedDoc.id,
      rollbackAuditId: trashedOutcome.rollbackAuditLog.id,
      item: {
        auditLogId: ctx.earliestEntry.id,
        target,
        restoredRevisionId: null,
        restoredVersion: trashedOutcome.trashedDoc.version,
        rollbackAuditLog: trashedOutcome.rollbackAuditLog,
      },
    };
  }

  const beforeRevisionId = ctx.earliestEntry.beforeRevisionId;
  if (!beforeRevisionId) return null;
  const targetRevision = await deps.kernel.proseTree.getRevisionById(beforeRevisionId);
  if (!targetRevision) return null;

  const outcome = await restoreOneDocumentInTx(deps, principal, {
    doc: ctx.doc,
    targetRevision,
    changeSummary: `Batch rollback (${batchId}) to v${targetRevision.version}`,
    suppressedCtx,
    markAgentUpdateRead: true,
  });
  const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, execCtx, {
    event: {
      action: "audit.batch_rollback",
      resource: `audit-batch:${batchId}`,
      spaceId: outcome.restoredDoc.spaceId,
      documentId: outcome.restoredDoc.id,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: outcome.restoredDoc.id,
      entityVersionBefore: ctx.doc.version,
      entityVersionAfter: outcome.restoredDoc.version,
      summary: `Batch-undid ${ctx.docBatchAuditIds.length} changes on "${outcome.restoredDoc.title}" to v${targetRevision.version}`,
      beforeRevisionId: outcome.beforeRevId,
      afterRevisionId: outcome.afterRevId,
      diffPreview: outcome.diffPreview,
      reversible: Boolean(outcome.beforeRevId && outcome.afterRevId),
      batchId: null,
      executionMode: EXECUTION_MODES.byKey.Autonomous,
    },
    reversedAuditIds: ctx.docBatchAuditIds,
    reversedRevisionIds: ctx.docBatchAfterRevIds,
  });

  const target = { entityType: "document" as const, entityId: outcome.restoredDoc.id };
  const events: PendingSseEvent[] = [
    documentChangedEvent(outcome.restoredDoc, principal),
    ...(outcome.restoredNodes ? [outlineBatchMutatedEvent(outcome.restoredDoc, principal)] : []),
    auditRolledBackEvent(
      { spaceId: outcome.restoredDoc.spaceId, target, document: outcome.restoredDoc },
      principal,
      {
        restoredRevisionId: targetRevision.id,
        restoredVersion: outcome.restoredDoc.version,
        rollbackAuditLog,
        affectedAuditIds: [],
        ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
      },
    ),
  ];

  return {
    events,
    changedDocumentId: outcome.restoredDoc.id,
    rollbackAuditId: rollbackAuditLog.id,
    item: {
      auditLogId: ctx.earliestEntry.id,
      target,
      restoredRevisionId: targetRevision.id,
      restoredVersion: outcome.restoredDoc.version,
      rollbackAuditLog,
      document: outcome.restoredDoc,
      ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
    },
  };
}

async function rollbackOneBatchEntity(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  batchId: string,
  entityCtx: BatchEntityRollbackContext,
): Promise<{
  readonly items: readonly BatchRollbackItemResult[];
  readonly restoredSchemaSpaceIds: readonly SpaceId[];
  readonly events: readonly PendingSseEvent[];
  readonly rollbackAuditId: AuditLogId | null;
}> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const items: BatchRollbackItemResult[] = [];
  const restoredSchemaSpaceIds: SpaceId[] = [];
  const events: PendingSseEvent[] = [];
  let rollbackAuditId: AuditLogId | null = null;

  for (const item of entityCtx.items) {
    const inspected = await inspectAndAuthorizeEntityUndo(deps, principal, item.entry, allSpaces);
    const applied = await applyEntityUndoInTx(deps, principal, inspected);
    const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, execCtx, {
      event: {
        action: "audit.batch_rollback",
        resource: `audit-batch:${batchId}`,
        spaceId: applied.spaceId,
        entityType: applied.target.entityType,
        entityId: applied.target.entityId,
        entityVersionBefore: inspected.currentVersion,
        entityVersionAfter: applied.restoredVersion,
        summary: applied.summary,
        reversible: false,
        batchId: null,
        executionMode: EXECUTION_MODES.byKey.Autonomous,
      },
      reversedAuditIds: [item.entry.id],
      reversedRevisionIds: [],
    });
    rollbackAuditId = rollbackAuditLog.id;
    if (applied.target.entityType === CORE_ENTITY_TYPES.byKey.EntityPropertySchema && applied.spaceId) {
      restoredSchemaSpaceIds.push(applied.spaceId);
    }
    events.push(...applied.events);
    items.push({
      auditLogId: item.entry.id,
      target: applied.target,
      restoredRevisionId: null,
      restoredVersion: applied.restoredVersion,
      rollbackAuditLog,
    });
  }

  return { items, restoredSchemaSpaceIds, events, rollbackAuditId };
}

export async function runBatchRollbackTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  plan: BatchRollbackPlan,
  suppressedCtx: ExecutionContext | undefined,
): Promise<BatchRollbackTxOutcome> {
  return deps.kernel.tx.runInTx(async () => {
    const items: BatchRollbackItemResult[] = [];
    const trashedDocumentIds: DocumentId[] = [];
    const deletedDocumentIds: DocumentId[] = [];
    const restoredSchemaSpaceIds: SpaceId[] = [];
    const purgedResources: PurgedDocumentResources[] = [];
    const pendingEvents: PendingSseEvent[] = [];
    const changedDocIds: DocumentId[] = [];
    let lastRollbackAuditId: AuditLogId | null = null;

    for (const ctx of plan.contexts) {
      const effects = await rollbackOneBatchDocument(
        deps,
        principal,
        execCtx,
        suppressedCtx,
        plan.batchId,
        ctx,
      );
      if (!effects) continue;
      lastRollbackAuditId = effects.rollbackAuditId;
      if (effects.purged) purgedResources.push(effects.purged);
      if (effects.item) items.push(effects.item);
      if (effects.trashedDocumentId) trashedDocumentIds.push(effects.trashedDocumentId);
      if (effects.deletedDocumentId) deletedDocumentIds.push(effects.deletedDocumentId);
      if (effects.changedDocumentId) changedDocIds.push(effects.changedDocumentId);
      pendingEvents.push(...effects.events);
    }

    for (const entityCtx of plan.entityContexts) {
      const effects = await rollbackOneBatchEntity(
        deps,
        principal,
        execCtx,
        plan.batchId,
        entityCtx,
      );
      lastRollbackAuditId = effects.rollbackAuditId ?? lastRollbackAuditId;
      items.push(...effects.items);
      restoredSchemaSpaceIds.push(...effects.restoredSchemaSpaceIds);
      pendingEvents.push(...effects.events);
    }

    const spaceOutcome = await rollbackCreatedSpacesInTx(deps, principal, execCtx, {
      action: "audit.batch_rollback",
      resource: `audit-batch:${plan.batchId}`,
      entries: plan.reversibleSpaceEntries,
    });
    pendingEvents.push(...spaceOutcome.events);
    lastRollbackAuditId = spaceOutcome.lastRollbackAuditId ?? lastRollbackAuditId;

    if (lastRollbackAuditId) {
      await deps.kernel.syncAudit.markMutationBatchReversed(
        principal.workspaceId,
        plan.batchId,
        lastRollbackAuditId,
        "rolled_back",
      );
    }

    const uniqueRestoredSchemaSpaceIds = [...new Set(restoredSchemaSpaceIds)];
    const batchResult: BatchRollbackResult = {
      batchId: plan.batchId,
      rolledBackCount:
        items.length +
        deletedDocumentIds.length +
        spaceOutcome.deletedSpaceIds.length,
      skippedAlreadyReversedCount: plan.skippedAlreadyReversedCount,
      conflicts: [],
      items,
      ...(trashedDocumentIds.length > 0 ? { trashedDocumentIds } : {}),
      ...(deletedDocumentIds.length > 0 ? { deletedDocumentIds } : {}),
      ...(spaceOutcome.deletedSpaceIds.length > 0
        ? { deletedSpaceIds: spaceOutcome.deletedSpaceIds }
        : {}),
      ...(uniqueRestoredSchemaSpaceIds.length > 0
        ? { restoredSchemaSpaceIds: uniqueRestoredSchemaSpaceIds }
        : {}),
    };

    return { batchResult, purgedResources, pendingEvents, changedDocIds };
  });
}
