import type { AuditBatchId, AuditLogId, BatchRollbackResult, DocumentId } from "@inkade/core";
import { defineCommand } from "../../application/command-contract.ts";
import {
  withSuppressedAudit,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { PurgedDocumentResources } from "../document-service.ts";
import { planBatchRollback, type BatchRollbackPlanResult } from "./batch-plan.ts";
import { runBatchRollbackTx } from "./batch-transaction.ts";
import type {
  AuditRollbackServiceDeps,
  BatchRollbackTxOutcome,
  PendingSseEvent,
} from "./contracts.ts";
import {
  resolveSingleRollbackTarget,
  runSingleRollbackTx,
  type SingleRollbackOutcome,
  type SingleRollbackTarget,
} from "./single-rollback.ts";

export interface RollbackSingleCommandInput {
  readonly auditLogId: AuditLogId;
  readonly force: boolean;
  readonly purgeCreated: boolean;
}

export interface RollbackBatchCommandInput {
  readonly batchId: AuditBatchId;
  readonly force: boolean;
  readonly purgeCreated: boolean;
}

/** Batch planning is lock-free: the plan either short-circuits or carries the writes to commit. */
export type RollbackBatchCommandOutput =
  | { readonly kind: "noop"; readonly result: BatchRollbackResult }
  | { readonly kind: "executed"; readonly outcome: BatchRollbackTxOutcome };

/**
 * The rollback transaction writes its own authoritative `audit.rollback*` entries, so the
 * pipeline's generic audit (and any outer `runAuditedUseCase`) must not append a second row.
 * Marking the caller's sink is the same mechanism `recordCapturedEvent` uses; `suppressSse`
 * stays off so the rollback frames and the `rollback` sync poke still reach subscribers.
 */
export function resolveRollbackExecCtx(ctx?: ExecutionContext): ExecutionContext {
  const sink = ctx?.auditSink ?? {};
  sink.recorded = true;
  return { ...withSuppressedAudit(ctx, { suppressSse: false }), auditSink: sink };
}

function enqueueRollbackEffects(
  deps: Pick<AuditRollbackServiceDeps, "documentService">,
  execCtx: ExecutionContext,
  principal: Principal,
  purgedResources: readonly PurgedDocumentResources[],
  pendingEvents: readonly PendingSseEvent[],
  changedDocIds: readonly DocumentId[],
): void {
  const postCommit = execCtx.postCommit;
  if (postCommit === undefined) return;
  if (purgedResources.length > 0) {
    postCommit.enqueueWake(() =>
      deps.documentService.cleanupPurgedResourcesAfterCommit(purgedResources),
    );
  }
  for (const event of pendingEvents) postCommit.enqueueEntityEvent(event);
  for (const docId of new Set(changedDocIds)) {
    postCommit.enqueueDocumentIndex(principal.workspaceId, docId);
  }
}

export function createRollbackSingleCommand(deps: AuditRollbackServiceDeps) {
  return defineCommand<RollbackSingleCommandInput, SingleRollbackTarget, SingleRollbackOutcome>({
    kind: "audit.rollback",
    mutatesSync: true,
    pokeReason: "rollback",
    // Optimistic version / ConflictRadar verification happens before the write lock is taken.
    prepare: ({ principal, input }) =>
      resolveSingleRollbackTarget(deps, principal, input.auditLogId, input.force, input.purgeCreated),
    commit: async ({ principal, prepared, execCtx }) => {
      const outcome = await runSingleRollbackTx(deps, principal, prepared, execCtx);
      enqueueRollbackEffects(
        deps,
        execCtx,
        principal,
        outcome.purgedResources ? [outcome.purgedResources] : [],
        outcome.pendingEvents,
        outcome.changedDocId ? [outcome.changedDocId] : [],
      );
      return outcome;
    },
  });
}

function shortCircuitResult(
  batchId: AuditBatchId,
  planned: Exclude<BatchRollbackPlanResult, { readonly kind: "ready" }>,
): BatchRollbackResult {
  if (planned.kind === "conflicts") {
    return {
      batchId,
      rolledBackCount: 0,
      skippedAlreadyReversedCount: planned.skippedAlreadyReversedCount,
      conflicts: planned.conflicts,
      items: [],
    };
  }
  return {
    batchId,
    rolledBackCount: 0,
    skippedAlreadyReversedCount: planned.skippedAlreadyReversedCount,
    conflicts: [],
    items: [],
  };
}

export function createRollbackBatchCommand(deps: AuditRollbackServiceDeps) {
  return defineCommand<
    RollbackBatchCommandInput,
    BatchRollbackPlanResult,
    RollbackBatchCommandOutput
  >({
    kind: "audit.batch_rollback",
    mutatesSync: (_input, planned, output) =>
      planned.kind === "ready" && output.kind === "executed",
    pokeReason: "rollback",
    // ConflictRadar planning only reads: nothing is written until the plan is provably clean.
    prepare: ({ principal, input }) =>
      planBatchRollback(deps, principal, input.batchId, input.force, input.purgeCreated),
    commit: async ({ principal, input, prepared, execCtx }) => {
      if (prepared.kind !== "ready") {
        return { kind: "noop", result: shortCircuitResult(input.batchId, prepared) };
      }
      const outcome = await runBatchRollbackTx(
        deps,
        principal,
        execCtx,
        prepared.plan,
        withSuppressedAudit(execCtx, { suppressSse: true }),
      );
      const primaryItem = outcome.batchResult.items[0];
      const primaryDoc = primaryItem?.document;
      const batchEvent: PendingSseEvent = {
        type: "audit.batch_rolled_back",
        workspaceId: principal.workspaceId,
        spaceId: primaryDoc?.spaceId ?? null,
        ...(primaryItem
          ? { entityType: primaryItem.target.entityType, entityId: primaryItem.target.entityId }
          : {}),
        documentId: primaryDoc?.id,
        documentKind: primaryDoc?.kind,
        tags: primaryDoc?.tags,
        actorType: principal.actorType,
        payload: outcome.batchResult,
      };
      enqueueRollbackEffects(
        deps,
        execCtx,
        principal,
        outcome.purgedResources,
        [...outcome.pendingEvents, batchEvent],
        outcome.changedDocIds,
      );
      return { kind: "executed", outcome };
    },
  });
}
