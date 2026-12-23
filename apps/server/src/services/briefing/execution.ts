import {
  AUDIT_PRINCIPAL_KINDS,
  BRIEFING_EXECUTION_PATHS,
  BRIEFING_TARGET_MODES,
  createId,
  ID_PREFIXES,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type AuditBatchId,
  type BriefingRunId,
  type BriefingTriggerKind,
  type Space,
  type SpaceId,
  AUDIT_DECISIONS,
  BRIEFING_RUN_STATUSES,
  EXECUTION_MODES,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { extractUpstreamErrorMessage } from "../ai-provider-factory.ts";
import { redactSensitiveSecrets } from "../../lib/redact-secrets.ts";
import { gatherBriefingEvidence } from "./evidence.ts";
import { runExternalWakeup } from "./external-wakeup.ts";
import { authorizeBriefingJobRuntimeTargetOp } from "./job-ops.ts";
import { runBuiltinRagBriefing } from "./rag-runner.ts";
import { resolveExecutionScope } from "./schedule.ts";
import type { BriefingRuntimeTransport, BriefingServiceDeps } from "./types.ts";
import {
  publishSpaceEntityChanged,
  type EntityChange,
} from "../../realtime/entity-events.ts";

/**
 * Emits one briefing run/job frame. Inside a `CommandPipeline` (`execCtx.postCommit` present) the
 * frame is queued and only fires after the outermost transaction commits, so a rolled-back
 * execution emits zero SSE frames.
 */
function publishBriefingChangeAfterCommit(
  deps: Pick<BriefingServiceDeps, "sseHub">,
  principal: Pick<Principal, "workspaceId">,
  actorType: Principal["actorType"],
  spaceId: SpaceId,
  change: EntityChange,
  execCtx?: ExecutionContext,
): void {
  if (execCtx?.suppressSse) return;
  const actor = { workspaceId: principal.workspaceId, actorType };
  const publish = (): void => {
    publishSpaceEntityChanged(deps.sseHub, actor, spaceId, change);
  };
  const postCommit = execCtx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
    return;
  }
  publish();
}

async function recordFailedBriefingRun(params: {
  readonly deps: BriefingServiceDeps;
  readonly callerPrincipal: Principal;
  readonly executionPrincipal: Principal;
  readonly job: AgentBriefingJobRecord;
  readonly runId: BriefingRunId;
  readonly batchId: AuditBatchId;
  readonly targetSpaceId: SpaceId;
  readonly startedMs: number;
  readonly rawMessage: string;
  readonly execCtx?: ExecutionContext | undefined;
}): Promise<AgentBriefingRunRecord> {
  const {
    deps,
    callerPrincipal,
    executionPrincipal,
    job,
    runId,
    batchId,
    targetSpaceId,
    startedMs,
    rawMessage,
    execCtx,
  } = params;
  const finishedAt = new Date().toISOString();
  const durationMs = Math.max(0, Date.now() - startedMs);
  const errorMessage =
    redactSensitiveSecrets(rawMessage.trim()) || "Briefing execution failed";

  const failedRun = await deps.kernel.object.updateBriefingRun(
    callerPrincipal.workspaceId,
    runId,
    { status: BRIEFING_RUN_STATUSES.byKey.Failed, errorMessage, durationMs, finishedAt },
  );
  await deps.kernel.object.updateBriefingJob(callerPrincipal.workspaceId, job.id, {
    lastRunAt: finishedAt,
    lastStatus: BRIEFING_RUN_STATUSES.byKey.Failed,
  });

  const activeSink = execCtx?.auditSink;
  if (activeSink) {
    activeSink.action = "briefing.run.failed";
    activeSink.resource = `briefing-job:${job.id}`;
    activeSink.spaceId = targetSpaceId;
    activeSink.batchId = batchId;
    activeSink.executionMode = EXECUTION_MODES.byKey.Autonomous;
    activeSink.summary = `Briefing "${job.name}" failed: ${errorMessage}`;
    activeSink.reversible = false;
  } else {
    await deps.auditService
      .recordPrincipalEvent(
        executionPrincipal,
        {
          transport: execCtx?.transport ?? "system",
          action: "briefing.run.failed",
          resource: `briefing-job:${job.id}`,
          spaceId: targetSpaceId,
          entityType: job.targetEntityType ?? "space",
          entityId: job.targetEntityId ?? targetSpaceId,
          decision: AUDIT_DECISIONS.byKey.Allowed,
          summary: `Briefing "${job.name}" failed: ${errorMessage}`,
          reversible: false,
          batchId,
          executionMode: EXECUTION_MODES.byKey.Autonomous,
        },
        execCtx,
      )
      .catch((err: unknown) => {
        deps.logger?.warn?.("Briefing failure audit event failed", {
          jobId: job.id,
          error: redactSensitiveSecrets(err instanceof Error ? err.message : String(err)),
        });
      });
  }

  publishBriefingChangeAfterCommit(
    deps,
    callerPrincipal,
    executionPrincipal.actorType,
    targetSpaceId,
    {
      entity: "briefing_run",
      action: "failed",
      entityId: failedRun.id,
      meta: { jobId: failedRun.jobId },
    },
    execCtx,
  );
  publishBriefingChangeAfterCommit(
    deps,
    callerPrincipal,
    executionPrincipal.actorType,
    targetSpaceId,
    {
      entity: "briefing_job",
      action: "updated",
      entityId: job.id,
    },
    execCtx,
  );

  return failedRun;
}

export async function executeBriefingJob(params: {
  readonly deps: BriefingServiceDeps;
  readonly transport: BriefingRuntimeTransport;
  readonly callerPrincipal: Principal;
  readonly job: AgentBriefingJobRecord;
  readonly allSpaces: readonly Space[];
  readonly targetSpaceId: SpaceId;
  readonly triggerKind: BriefingTriggerKind;
  readonly simulateError?: string | undefined;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<AgentBriefingRunRecord> {
  const {
    deps,
    transport,
    callerPrincipal,
    job,
    allSpaces,
    triggerKind,
    simulateError,
    ctx,
  } = params;
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const batchId = createId(ID_PREFIXES.auditBatch);

  const { effectiveScope, tokenPolicyError } = await resolveExecutionScope(
    deps.kernel,
    callerPrincipal,
    job,
    allSpaces,
  );
  const executionPrincipal: Principal =
    callerPrincipal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token
      ? { ...callerPrincipal, scope: effectiveScope, actorType: "agent" }
      : { ...callerPrincipal, scope: effectiveScope };

  // Validate effective scope against the live target entity & space BEFORE executing or creating anything.
  const requiredTargetPerm =
    job.executionPath === BRIEFING_EXECUTION_PATHS.byKey.ExternalAde
      ? "append"
      : job.target.mode === BRIEFING_TARGET_MODES.byKey.DailySection
        ? "append"
        : "write";
  const effectiveTargetSpaceId = await authorizeBriefingJobRuntimeTargetOp(
    deps,
    executionPrincipal,
    job,
    requiredTargetPerm,
    allSpaces,
  );

  const run = await deps.kernel.object.createBriefingRun(callerPrincipal.workspaceId, {
    jobId: job.id,
    triggerKind,
    status: job.executionPath === BRIEFING_EXECUTION_PATHS.byKey.ExternalAde ? "dispatched" : "succeeded",
    batchId,
    startedAt,
  });

  const fail = (rawMessage: string) =>
    recordFailedBriefingRun({
      deps,
      callerPrincipal,
      executionPrincipal,
      job,
      runId: run.id,
      batchId,
      targetSpaceId: effectiveTargetSpaceId,
      startedMs,
      rawMessage,
      execCtx: ctx,
    });

  if (simulateError) return fail(simulateError);
  if (tokenPolicyError) return fail(tokenPolicyError);

  try {
    const evidence = await gatherBriefingEvidence(deps, executionPrincipal, job, allSpaces);

    if (job.executionPath === BRIEFING_EXECUTION_PATHS.byKey.ExternalAde) {
      return await runExternalWakeup({
        deps,
        principal: executionPrincipal,
        job,
        run,
        batchId,
        targetSpaceId: effectiveTargetSpaceId,
        allSpaces,
        evidence,
        triggerKind,
        startedMs,
        ctx,
      });
    }

    return await runBuiltinRagBriefing({
      deps,
      transport,
      principal: executionPrincipal,
      job,
      run,
      batchId,
      targetSpaceId: effectiveTargetSpaceId,
      allSpaces,
      evidence,
      startedMs,
      triggerKind,
      ctx,
    });
  } catch (err) {
    // intentional-fallback: return a structured failure result from the upstream error
    return fail(extractUpstreamErrorMessage(err, "Briefing execution failed"));
  }
}
