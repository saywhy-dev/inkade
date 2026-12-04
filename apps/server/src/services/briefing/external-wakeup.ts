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
} from "@inkade/core";
import { withSuppressedAudit, type ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { renderTemplateTokens } from "./render.ts";
import type { BriefingServiceDeps, GatheredBriefingEvidence } from "./types.ts";
import { publishSpaceEntityChanged } from "../../realtime/entity-events.ts";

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
  const binding = await deps.threadBindingRepo.getThreadBindingById(workspaceId, job.bindingId);
  if (!binding) {
    return fallbackSpaceId;
  }

  const bindingDoc = await deps.documentRepo.getDocumentById(workspaceId, binding.documentId);
  const eventSpaceId = bindingDoc ? bindingDoc.spaceId : fallbackSpaceId;
  const nextStep: AgentStepItem = {
    id: createId(ID_PREFIXES.agentStep),
    label: `Briefing wakeup: ${job.name} (${triggerKind}, batch ${batchId})`,
    status: "running",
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

export async function dispatchExternalWakeup(params: {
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
  const { deps, principal, job, run, batchId, targetSpaceId, allSpaces, evidence, triggerKind, startedMs, ctx } = params;
  const workspaceId = principal.workspaceId;
  const transport = ctx?.transport ?? "system";

  const eventSpaceId = await appendBindingWakeupStep(
    deps,
    principal,
    job,
    batchId,
    triggerKind,
    targetSpaceId,
    ctx,
  );

  const renderedPrompt = renderTemplateTokens(job.promptTemplate, job);
  const finishedAt = new Date().toISOString();
  const durationMs = Math.max(0, Date.now() - startedMs);
  const summaryText = `Dispatched ADE wakeup for "${job.name}" (${evidence.allowedDocumentIds.length} scoped docs)`;

  const completedRun = await deps.briefingRepo.updateBriefingRun(workspaceId, run.id, {
    status: "dispatched",
    batchId,
    summary: summaryText,
    citations: evidence.citations,
    durationMs,
    finishedAt,
  });
  await deps.briefingRepo.updateBriefingJob(workspaceId, job.id, {
    lastRunAt: finishedAt,
    lastStatus: "dispatched",
  });

  await deps.auditService.recordCapturedEvent(
    principal,
    {
      transport,
      action: "briefing.wakeup",
      resource: `briefing-job:${job.id}`,
      spaceId: eventSpaceId,
      summary: summaryText,
      reversible: false,
      irreversibleReason: "External ADE wakeup signal dispatch",
      batchId,
      executionMode: "autonomous",
    },
    ctx,
  );

  deps.sseHub.publish({
    type: "briefing.wakeup",
    workspaceId,
    spaceId: eventSpaceId,
    actorType: principal.actorType,
    payload: {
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
    },
  });
  publishSpaceEntityChanged(
    deps.sseHub,
    { workspaceId, actorType: principal.actorType },
    eventSpaceId,
    {
      entity: "briefing_job",
      action: "updated",
      entityId: job.id,
    },
  );

  return completedRun;
}
