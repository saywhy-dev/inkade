import {
  createId,
  ID_PREFIXES,
  summarizeEffectiveScope,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type AgentStepItem,
  type AuditBatchId,
  type BriefingTriggerKind,
  type Space,
  type SpaceId,
  AGENT_STEP_STATUSES,
  AUDIT_TRANSPORTS,
  BRIEFING_RUN_STATUSES,
  EXECUTION_MODES,
} from "@inkade/core";
import {
  createCommandPipeline,
  type CommandPipeline,
} from "../../application/command-pipeline.ts";
import { defineCommand } from "../../application/command-contract.ts";
import {
  createExecutionContext,
  withSuppressedAudit,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { renderTemplateTokens } from "./render.ts";
import type { BriefingServiceDeps, GatheredBriefingEvidence } from "./types.ts";
import {
  publishSpaceEntityChanged,
  type EntityChange,
} from "../../realtime/entity-events.ts";

/**
 * The shared pipeline wins when the host injects it; a local one over the same kernel keeps the
 * `external_ade` dispatch transactional in tests and before `create-services` wiring lands
 * (same fallback as `rag-runner.ts` for the `builtin_rag` path).
 */
function resolveExternalWakeupPipeline(deps: BriefingServiceDeps): CommandPipeline {
  return (
    deps.commandPipeline ??
    createCommandPipeline({
      kernel: deps.kernel,
      sseHub: deps.sseHub,
      auditService: deps.auditService,
      ...(deps.onDocumentChanged !== undefined
        ? { onDocumentChanged: deps.onDocumentChanged }
        : {}),
    })
  );
}

/**
 * Emits one briefing SSE frame. Inside a `CommandPipeline` (`ctx.postCommit` present) the frame is
 * queued and only fires after the outermost transaction commits, so a rolled-back dispatch emits
 * zero frames.
 */
function publishBriefingChangeAfterCommit(
  deps: Pick<BriefingServiceDeps, "sseHub">,
  principal: Principal,
  spaceId: SpaceId,
  change: EntityChange,
  ctx?: ExecutionContext,
): void {
  if (ctx?.suppressSse) return;
  const publish = (): void => {
    publishSpaceEntityChanged(deps.sseHub, principal, spaceId, change);
  };
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
    return;
  }
  publish();
}

async function appendBindingWakeupStep(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: AgentBriefingJobRecord,
  batchId: AuditBatchId,
  triggerKind: BriefingTriggerKind,
  fallbackSpaceId: SpaceId,
  ctx?: ExecutionContext,
): Promise<SpaceId> {
  if (!job.bindingId) {
    return fallbackSpaceId;
  }

  const workspaceId = principal.workspaceId;
  const binding = await deps.kernel.object.getThreadBindingById(workspaceId, job.bindingId);
  if (!binding) {
    return fallbackSpaceId;
  }

  const eventSpaceId = binding.spaceId || fallbackSpaceId;
  const nextStep: AgentStepItem = {
    id: createId(ID_PREFIXES.agentStep),
    label: `Briefing wakeup: ${job.name} (${triggerKind}, batch ${batchId})`,
    status: AGENT_STEP_STATUSES.byKey.Running,
  };
  const updatedSteps = [...(binding.progressSteps ?? []).slice(-99), nextStep];
  await deps.threadBindingService.updateBinding(
    principal,
    binding.id,
    { progressSteps: updatedSteps },
    withSuppressedAudit(ctx),
  );
  return eventSpaceId;
}

interface ExternalWakeupInput {
  readonly job: AgentBriefingJobRecord;
  readonly run: AgentBriefingRunRecord;
  readonly batchId: AuditBatchId;
  readonly targetSpaceId: SpaceId;
  readonly allSpaces: readonly Space[];
  readonly evidence: GatheredBriefingEvidence;
  readonly triggerKind: BriefingTriggerKind;
  readonly startedMs: number;
}

/**
 * `external_ade` briefing run: records the binding progress step, the dispatched run + job status
 * and the explicit irreversible `briefing.wakeup` audit row in one short commit, then emits the
 * wakeup frame plus the job frame strictly after it.
 *
 * `mutating: false` matches `builtin_rag`'s write command: the dispatch records its own audit row
 * (via `recordCapturedEvent`), so the pipeline must neither append a duplicate envelope row on
 * success nor swallow the caller's `"briefing.run.failed"` row by recording a generic
 * `prepare`/`commit` failure.
 */
function createExternalWakeupCommand(params: { readonly deps: BriefingServiceDeps }) {
  const { deps } = params;
  return defineCommand<ExternalWakeupInput, undefined, AgentBriefingRunRecord>({
    kind: "briefing.external_wakeup",
    mutating: false,
    mutatesSync: true,
    pokeReason: "briefing",
    commit: async ({ principal, input, execCtx }) => {
      const { job, run, batchId, targetSpaceId, allSpaces, evidence, triggerKind, startedMs } = input;
      const workspaceId = principal.workspaceId;
      const transport = execCtx.transport;

      const eventSpaceId = await appendBindingWakeupStep(
        deps,
        principal,
        job,
        batchId,
        triggerKind,
        targetSpaceId,
        execCtx,
      );

      const renderedPrompt = renderTemplateTokens(job.promptTemplate, job);
      const finishedAt = new Date().toISOString();
      const durationMs = Math.max(0, Date.now() - startedMs);
      const summaryText = `Dispatched ADE wakeup for "${job.name}" (${evidence.allowedDocumentIds.length} scoped docs)`;

      const completedRun = await deps.kernel.object.updateBriefingRun(workspaceId, run.id, {
        status: BRIEFING_RUN_STATUSES.byKey.Dispatched,
        batchId,
        summary: summaryText,
        citations: evidence.citations,
        durationMs,
        finishedAt,
      });
      await deps.kernel.object.updateBriefingJob(workspaceId, job.id, {
        lastRunAt: finishedAt,
        lastStatus: BRIEFING_RUN_STATUSES.byKey.Dispatched,
      });

      await deps.auditService.recordCapturedEvent(
        principal,
        {
          transport,
          action: "briefing.wakeup",
          resource: `briefing-job:${job.id}`,
          spaceId: eventSpaceId,
          entityType: job.targetEntityType ?? "space",
          entityId: job.targetEntityId ?? eventSpaceId,
          summary: summaryText,
          reversible: false,
          irreversibleReason: "External ADE wakeup signal dispatch",
          batchId,
          executionMode: EXECUTION_MODES.byKey.Autonomous,
        },
        execCtx,
      );

      const wakeupPayload = {
        runId: completedRun.id,
        jobId: job.id,
        jobName: job.name,
        batchId,
        bindingId: job.bindingId,
        prompt: renderedPrompt,
        allowedDocumentIds: evidence.allowedDocumentIds,
        contextPackSlugs: evidence.contextPackSlugs,
        target: job.target,
        scopeSummary: summarizeEffectiveScope(principal.scope, allSpaces),
      };
      const publishWakeup = (): void => {
        deps.sseHub.publish({
          type: "briefing.wakeup",
          workspaceId,
          spaceId: eventSpaceId,
          actorType: principal.actorType,
          payload: wakeupPayload,
        });
      };
      const postCommit = execCtx.postCommit;
      if (execCtx.suppressSse !== true) {
        if (postCommit !== undefined) postCommit.enqueueSse(publishWakeup);
        else publishWakeup();
      }
      publishBriefingChangeAfterCommit(
        deps,
        principal,
        eventSpaceId,
        { entity: "briefing_job", action: "updated", entityId: job.id },
        execCtx,
      );

      return completedRun;
    },
  });
}

/**
 * Runs the `external_ade` dispatch through the command pipeline: the caller keeps its own ingress
 * and `postCommit` queue, so every SSE frame waits for the outermost commit.
 */
export async function runExternalWakeup(params: {
  readonly deps: BriefingServiceDeps;
  readonly principal: Principal;
  readonly job: AgentBriefingJobRecord;
  readonly run: AgentBriefingRunRecord;
  readonly batchId: AuditBatchId;
  readonly targetSpaceId: SpaceId;
  readonly allSpaces: readonly Space[];
  readonly evidence: GatheredBriefingEvidence;
  readonly triggerKind: BriefingTriggerKind;
  readonly startedMs: number;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<AgentBriefingRunRecord> {
  const { deps, principal, ctx, ...input } = params;
  return resolveExternalWakeupPipeline(deps).run(
    createExternalWakeupCommand({ deps }),
    principal,
    input,
    ctx ?? createExecutionContext({ transport: AUDIT_TRANSPORTS.byKey.System }),
  );
}
