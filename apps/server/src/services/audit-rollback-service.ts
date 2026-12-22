import {
  type AuditBatchId,
  type AuditLogId,
  type AuditRollbackResult,
  type BatchRollbackInput,
  type BatchRollbackPreviewResult,
  type BatchRollbackResult,
} from "@inkade/core";
import {
  createCommandPipeline,
  type CommandPipeline,
} from "../application/command-pipeline.ts";
import type { ExecutionContext } from "../application/execution-context.ts";
import { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  createRollbackBatchCommand,
  createRollbackSingleCommand,
  resolveRollbackExecCtx,
} from "./audit-rollback/commands.ts";
import type {
  AuditRollbackServiceDeps,
  SingleRollbackOptions,
} from "./audit-rollback/contracts.ts";
import { previewBatchRollback } from "./audit-rollback/preview.ts";

export {
  CREATED_ENTITY_ACTIONS,
  type AuditRollbackServiceDeps,
  type SingleRollbackOptions,
} from "./audit-rollback/contracts.ts";

function isExecutionContext(value: unknown): value is ExecutionContext {
  return typeof value === "object" && value !== null && "transport" in value;
}

export class AuditRollbackService {
  private readonly pipeline: CommandPipeline;

  constructor(private readonly deps: AuditRollbackServiceDeps) {
    this.pipeline =
      deps.commandPipeline ??
      createCommandPipeline({
        kernel: deps.kernel,
        sseHub: deps.sseHub ?? new SseHub({ spaces: deps.kernel }),
        auditService: deps.auditService,
        ...(deps.onDocumentChanged !== undefined
          ? { onDocumentChanged: deps.onDocumentChanged }
          : {}),
      });
  }

  /** Rewinds one audited entity or document mutation after verifying optimistic versions and ledger continuity. */
  async rollback(
    principal: Principal,
    auditLogId: AuditLogId,
    optionsOrCtx?: SingleRollbackOptions | ExecutionContext,
    maybeCtx?: ExecutionContext,
  ): Promise<AuditRollbackResult> {
    const force = isExecutionContext(optionsOrCtx) ? false : optionsOrCtx?.force === true;
    const purgeCreated = isExecutionContext(optionsOrCtx) ? false : optionsOrCtx?.purgeCreated === true;
    const ctx = isExecutionContext(optionsOrCtx) ? optionsOrCtx : maybeCtx;

    const outcome = await this.pipeline.run(
      createRollbackSingleCommand(this.deps),
      principal,
      { auditLogId, force, purgeCreated },
      resolveRollbackExecCtx(ctx),
    );

    return {
      target: outcome.target,
      ...(outcome.restoredRevisionId !== undefined
        ? { restoredRevisionId: outcome.restoredRevisionId }
        : {}),
      ...(outcome.restoredVersion !== undefined
        ? { restoredVersion: outcome.restoredVersion }
        : {}),
      ...(outcome.trashedDocumentId !== undefined
        ? { trashedDocumentId: outcome.trashedDocumentId }
        : {}),
      ...(outcome.compensationMode !== undefined
        ? { compensationMode: outcome.compensationMode }
        : {}),
      rollbackAuditLog: outcome.rollbackAuditLog,
      affectedAuditIds: outcome.affectedAuditIds,
      ...(outcome.document ? { document: outcome.document } : {}),
      ...(outcome.nodes ? { nodes: outcome.nodes } : {}),
    };
  }

  /**
   * Read-only preflight reversibility matrix for an audit batch. Classifies every entry into
   * `reversible`, `needsComparison`, or `irreversible` without mutating state or leaking
   * unauthorized target titles/IDs outside the caller's effective scope.
   */
  previewBatchRollback(
    principal: Principal,
    batchId: AuditBatchId,
  ): Promise<BatchRollbackPreviewResult> {
    return previewBatchRollback(this.deps, principal, batchId);
  }

  /**
   * Atomically rewinds every entity and document touched in a Quiet Autonomy `batchId` back to
   * its pre-batch state, reporting ConflictRadar conflicts when subsequent edits or version drift exist.
   * Created documents default to soft-delete (move to Trash); pass `purgeCreated: true` with
   * `hard_delete` permission only for explicit permanent purge.
   */
  async rollbackBatch(
    principal: Principal,
    batchId: AuditBatchId,
    input: BatchRollbackInput = {},
    execCtx?: ExecutionContext,
  ): Promise<BatchRollbackResult> {
    const output = await this.pipeline.run(
      createRollbackBatchCommand(this.deps),
      principal,
      { batchId, force: input.force === true, purgeCreated: input.purgeCreated === true },
      resolveRollbackExecCtx(execCtx),
    );
    return output.kind === "noop" ? output.result : output.outcome.batchResult;
  }
}
