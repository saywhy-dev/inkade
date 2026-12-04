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
  type AuditRollbackServiceDeps,
  type BatchRollbackTxOutcome,
} from "./audit-rollback/contracts.ts";
import { auditRolledBackEvent, documentChangedEvent, outlineBatchMutatedEvent } from "./audit-rollback/events.ts";
import { computeDocumentCascade } from "./audit-rollback/ledger.ts";
import {
  resolveSingleRollbackTarget,
  runSingleRollbackTx,
} from "./audit-rollback/single-rollback.ts";

export type { AuditRollbackServiceDeps } from "./audit-rollback/contracts.ts";

export class AuditRollbackService {
  constructor(private readonly deps: AuditRollbackServiceDeps) {}

  /** Rewinds one audited mutation to its before-revision, refusing unverified ledger state. */
  async rollback(
    principal: Principal,
    auditLogId: AuditLogId,
    ctx?: ExecutionContext,
  ): Promise<AuditRollbackResult> {
    const target = await resolveSingleRollbackTarget(this.deps, principal, auditLogId);
    const { record, doc } = target;

    const cascade = await computeDocumentCascade(
      this.deps.auditRepo,
      principal.workspaceId,
      doc.id,
      record,
      null,
      `Audit log "${record.id}" could not be verified in document ledger; refusing rollback`,
    );

    const outcome = await runSingleRollbackTx(this.deps, principal, target, ctx);
    const finalDoc = outcome.restoredDoc;

    this.deps.sseHub?.publish(documentChangedEvent(finalDoc, principal));
    if (outcome.restoredNodes) {
      this.deps.sseHub?.publish(outlineBatchMutatedEvent(finalDoc, principal));
    }
    this.deps.onDocumentChanged?.(principal.workspaceId, finalDoc.id);
    this.deps.sseHub?.publish(
      auditRolledBackEvent(finalDoc, principal, {
        restoredRevisionId: target.targetRevision.id,
        rollbackAuditLog: outcome.rollbackAuditLog,
        affectedAuditIds: cascade.affectedAuditIds,
        document: finalDoc,
        ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
      }),
    );

    return {
      restoredRevisionId: target.targetRevision.id,
      rollbackAuditLog: outcome.rollbackAuditLog,
      affectedAuditIds: cascade.affectedAuditIds,
      document: finalDoc,
      ...(outcome.restoredNodes ? { nodes: outcome.restoredNodes } : {}),
    };
  }

  /**
   * Atomically rewinds every document touched in a Quiet Autonomy `batchId` back to its
   * pre-batch revision snapshot. When subsequent manual human edits exist and `force` is false,
   * returns ConflictRadar conflicts instead of silently overwriting human changes.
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

    const primaryDoc = outcome.batchResult.items[0]?.document;
    this.deps.sseHub?.publish({
      type: "audit.batch_rolled_back",
      workspaceId: principal.workspaceId,
      spaceId: primaryDoc?.spaceId ?? null,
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
