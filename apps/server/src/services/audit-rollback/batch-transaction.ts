import {
  type AuditLogId,
  type BatchRollbackItemResult,
  type BatchRollbackResult,
  type DocumentId,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { PurgedDocumentResources } from "../document-service.ts";
import { recordRollbackAuditAndMarkReversed } from "./audit-stamp.ts";
import type {
  AuditRollbackServiceDeps,
  BatchDocRollbackContext,
  BatchRollbackPlan,
  BatchRollbackTxOutcome,
  PendingSseEvent,
} from "./contracts.ts";
import {
  auditRolledBackEvent,
  documentChangedEvent,
  outlineBatchMutatedEvent,
} from "./events.ts";
import { purgeImportedDocumentInTx } from "./purge.ts";
import { restoreOneDocumentInTx } from "./restore.ts";
import { rollbackSpaceEntriesInTx } from "./space-entries.ts";

/**
 * Applies a batch rollback plan atomically: every document is rewound or purged, space entries are
 * undone, the mutation batch is marked reversed, and all SSE traffic is buffered so nothing is
 * published before the transaction commits.
 */
export async function runBatchRollbackTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  plan: BatchRollbackPlan,
  suppressedCtx: ExecutionContext | undefined,
): Promise<BatchRollbackTxOutcome> {
  return deps.tx.runInTx(async () => {
    const items: BatchRollbackItemResult[] = [];
    const deletedDocumentIds: DocumentId[] = [];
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
      if (effects.deletedDocumentId) deletedDocumentIds.push(effects.deletedDocumentId);
      if (effects.changedDocumentId) changedDocIds.push(effects.changedDocumentId);
      pendingEvents.push(...effects.events);
    }

    const spaceOutcome = await rollbackSpaceEntriesInTx(deps, principal, execCtx, {
      batchId: plan.batchId,
      entries: plan.reversibleSpaceEntries,
    });
    pendingEvents.push(...spaceOutcome.events);
    lastRollbackAuditId = spaceOutcome.lastRollbackAuditId ?? lastRollbackAuditId;

    if (lastRollbackAuditId) {
      await deps.auditRepo.markMutationBatchReversed(
        principal.workspaceId,
        plan.batchId,
        lastRollbackAuditId,
        "rolled_back",
      );
    }

    const batchResult: BatchRollbackResult = {
      batchId: plan.batchId,
      rolledBackCount:
        items.length +
        deletedDocumentIds.length +
        spaceOutcome.deletedSpaceIds.length +
        spaceOutcome.restoredSchemaSpaceIds.length,
      skippedAlreadyReversedCount: plan.skippedAlreadyReversedCount,
      conflicts: [],
      items,
      ...(deletedDocumentIds.length > 0 ? { deletedDocumentIds } : {}),
      ...(spaceOutcome.deletedSpaceIds.length > 0
        ? { deletedSpaceIds: spaceOutcome.deletedSpaceIds }
        : {}),
      ...(spaceOutcome.restoredSchemaSpaceIds.length > 0
        ? { restoredSchemaSpaceIds: spaceOutcome.restoredSchemaSpaceIds }
        : {}),
    };

    return { batchResult, purgedResources, pendingEvents, changedDocIds };
  });
}

interface BatchDocEffects {
  readonly purged?: PurgedDocumentResources | undefined;
  readonly item?: BatchRollbackItemResult | undefined;
  readonly events: readonly PendingSseEvent[];
  readonly deletedDocumentId?: DocumentId | undefined;
  readonly changedDocumentId?: DocumentId | undefined;
  readonly rollbackAuditId: AuditLogId;
}

/** One document of the batch: purge the import it created, or rewind it to its before-revision. */
async function rollbackOneBatchDocument(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  suppressedCtx: ExecutionContext | undefined,
  batchId: string,
  ctx: BatchDocRollbackContext,
): Promise<BatchDocEffects | null> {
  if (ctx.isCreatedImport) {
    const purgedOutcome = await purgeImportedDocumentInTx(deps, principal, execCtx, {
      batchId,
      doc: ctx.doc,
      docBatchAuditIds: ctx.docBatchAuditIds,
      docBatchAfterRevIds: ctx.docBatchAfterRevIds,
    });
    return {
      purged: purgedOutcome.purged,
      events: [purgedOutcome.event],
      deletedDocumentId: ctx.doc.id,
      rollbackAuditId: purgedOutcome.rollbackAuditLog.id,
    };
  }

  const beforeRevisionId = ctx.earliestEntry.beforeRevisionId;
  if (!beforeRevisionId) return null;
  const targetRevision = await deps.revisionLinkRepo.getRevisionById(beforeRevisionId);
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
      summary: `Batch-undid ${ctx.docBatchAuditIds.length} changes on "${outcome.restoredDoc.title}" to v${targetRevision.version}`,
      beforeRevisionId: outcome.beforeRevId,
      afterRevisionId: outcome.afterRevId,
      diffPreview: outcome.diffPreview,
      reversible: Boolean(outcome.beforeRevId && outcome.afterRevId),
      batchId: null,
      executionMode: "autonomous",
    },
    reversedAuditIds: ctx.docBatchAuditIds,
    reversedRevisionIds: ctx.docBatchAfterRevIds,
  });

  const events: PendingSseEvent[] = [
    documentChangedEvent(outcome.restoredDoc, principal),
    ...(outcome.restoredNodes ? [outlineBatchMutatedEvent(outcome.restoredDoc, principal)] : []),
    auditRolledBackEvent(outcome.restoredDoc, principal, {
      restoredRevisionId: targetRevision.id,
      rollbackAuditLog,
      affectedAuditIds: [],
      document: outcome.restoredDoc,
      ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
    }),
  ];

  return {
    events,
    changedDocumentId: outcome.restoredDoc.id,
    rollbackAuditId: rollbackAuditLog.id,
    item: {
      auditLogId: ctx.earliestEntry.id,
      documentId: outcome.restoredDoc.id,
      restoredRevisionId: targetRevision.id,
      rollbackAuditLog,
      document: outcome.restoredDoc,
      ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
    },
  };
}
