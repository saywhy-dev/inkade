import {
  type AuditBatchId,
  type AuditLogId,
  type AuditRollbackResult,
  type BatchRollbackInput,
  type BatchRollbackResult,
} from "@inkade/core";
import {
  withSuppressedAudit,
  type ExecutionContext,
} from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import { planBatchRollback } from "./audit-rollback/batch-plan.ts";
import { runBatchRollbackTx } from "./audit-rollback/batch-transaction.ts";
import {
  CREATED_ENTITY_ACTIONS,
  type AuditRollbackServiceDeps,
  type BatchRollbackTxOutcome,
  type SingleRollbackOptions,
} from "./audit-rollback/contracts.ts";
import {
  resolveSingleRollbackTarget,
  runSingleRollbackTx,
} from "./audit-rollback/single-rollback.ts";

export {
  CREATED_ENTITY_ACTIONS,
  type AuditRollbackServiceDeps,
  type SingleRollbackOptions,
};

function isExecutionContext(value: unknown): value is ExecutionContext {
  return typeof value === "object" && value !== null && "transport" in value;
}

export class AuditRollbackService {
  constructor(private readonly deps: AuditRollbackServiceDeps) {}

  /** Rewinds one audited entity or document mutation after verifying optimistic versions and ledger continuity. */
  async rollback(
    principal: Principal,
    auditLogId: AuditLogId,
    optionsOrCtx?: SingleRollbackOptions | ExecutionContext,
    maybeCtx?: ExecutionContext,
  ): Promise<AuditRollbackResult> {
    const force = isExecutionContext(optionsOrCtx) ? false : optionsOrCtx?.force === true;
    const ctx = isExecutionContext(optionsOrCtx) ? optionsOrCtx : maybeCtx;

    const target = await resolveSingleRollbackTarget(this.deps, principal, auditLogId, force);
    const outcome = await runSingleRollbackTx(this.deps, principal, target, ctx);

    if (outcome.purgedResources) {
      await this.deps.documentService.cleanupPurgedResourcesAfterCommit([outcome.purgedResources]);
    }
    for (const evt of outcome.pendingEvents) {
      this.deps.sseHub?.publish(evt);
    }
    if (outcome.changedDocId) {
      this.deps.onDocumentChanged?.(principal.workspaceId, outcome.changedDocId);
    }

    return {
      target: outcome.target,
      ...(outcome.restoredRevisionId !== undefined
        ? { restoredRevisionId: outcome.restoredRevisionId }
        : {}),
      ...(outcome.restoredVersion !== undefined
        ? { restoredVersion: outcome.restoredVersion }
        : {}),
      rollbackAuditLog: outcome.rollbackAuditLog,
      affectedAuditIds: outcome.affectedAuditIds,
      ...(outcome.document ? { document: outcome.document } : {}),
      ...(outcome.nodes ? { nodes: outcome.nodes } : {}),
    };
  }

  /**
   * Atomically rewinds every entity and document touched in a Quiet Autonomy `batchId` back to
   * its pre-batch state, reporting ConflictRadar conflicts when subsequent edits or version drift exist.
   */
  async rollbackBatch(
    principal: Principal,
    batchId: AuditBatchId,
    input: BatchRollbackInput = {},
    execCtx?: ExecutionContext,
  ): Promise<BatchRollbackResult> {
    const planned = await planBatchRollback(this.deps, principal, batchId, input.force === true);
    if (planned.kind === "already-reversed") {
      return {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: planned.skippedAlreadyReversedCount,
        conflicts: [],
        items: [],
      };
    }
    if (planned.kind === "conflicts") {
      return {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: planned.skippedAlreadyReversedCount,
        conflicts: planned.conflicts,
        items: [],
      };
    }

    const outcome = await runBatchRollbackTx(
      this.deps,
      principal,
      execCtx,
      planned.plan,
      withSuppressedAudit(execCtx, { suppressSse: true }),
    );
    await this.publishBatchRollback(principal, outcome);
    return outcome.batchResult;
  }

  private async publishBatchRollback(
    principal: Principal,
    outcome: BatchRollbackTxOutcome,
  ): Promise<void> {
    await this.deps.documentService.cleanupPurgedResourcesAfterCommit(outcome.purgedResources);
    for (const evt of outcome.pendingEvents) {
      this.deps.sseHub?.publish(evt);
    }

    const primaryItem = outcome.batchResult.items[0];
    const primaryDoc = primaryItem?.document;
    this.deps.sseHub?.publish({
      type: "audit.batch_rolled_back",
      workspaceId: principal.workspaceId,
      spaceId: primaryDoc?.spaceId ?? null,
      ...(primaryItem ? { entityType: primaryItem.target.entityType, entityId: primaryItem.target.entityId } : {}),
      documentId: primaryDoc?.id,
      documentKind: primaryDoc?.kind,
      tags: primaryDoc?.tags,
      actorType: principal.actorType,
      payload: outcome.batchResult,
    });
    for (const docId of outcome.changedDocIds) {
      this.deps.onDocumentChanged?.(principal.workspaceId, docId);
    }
  }
}
