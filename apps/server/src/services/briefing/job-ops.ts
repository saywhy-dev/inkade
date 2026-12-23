import {
  BRIEFING_EXECUTION_PATHS,
  BRIEFING_PRESET_TEMPLATES,
  BRIEFING_TARGET_MODES,
  createBriefingJobInputSchema,
  InkadeError,
  SCOPE_ACTIONS,
  updateBriefingJobInputSchema,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type BriefingJobId,
  type BriefingRunId,
  type CreateBriefingJobInput,
  type OpenEntityType,
  type ParsedCreateBriefingJobInput,
  type ParsedUpdateBriefingJobInput,
  type Space,
  type SpaceId,
  type UpdateBriefingJobInput,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { ListBriefingRunsOptions } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { resolveFallbackSpace } from "../../lib/default-space-resolver.ts";
import {
  publishSpaceEntityChanged,
  type EntityChange,
} from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import {
  loadEntityTargetRecord,
  toLoadedScopeTarget,
} from "../entity-target-auth.ts";
import {
  assertSourcesWithinScope,
  authorizeOptionalJobTargetEntity,
  creationAudit,
  enrichJobNextRun,
  filterVisibleBriefingJobs,
  filterVisibleBriefingRuns,
  isLoadedBriefingTargetAvailable,
  resolveTargetSpaceId,
  validateScheduleConfig,
} from "./schedule.ts";
import type {
  BriefingServiceDeps,
  ListBriefingJobsResult,
} from "./types.ts";

/**
 * Emits one briefing-job/run entity frame.
 *
 * Inside a `CommandPipeline` (`ctx.postCommit` present) the frame is queued and only fires after the
 * outermost transaction commits, so a rolled-back job write emits zero SSE frames. Direct service
 * calls outside the pipeline keep the original synchronous path.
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

/**
 * Registers the live Cron timer for a job that just committed.
 *
 * Deferred through `ctx.postCommit` whenever the write runs inside a transaction: a rolled-back job
 * row must never leave an orphan timer ticking against data that does not exist.
 */
function scheduleCronAfterCommit(
  scheduleSingleJob: (job: AgentBriefingJobRecord) => void,
  job: AgentBriefingJobRecord,
  ctx?: ExecutionContext,
): void {
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueCleanup("briefing.cron_update", () => scheduleSingleJob(job));
    return;
  }
  scheduleSingleJob(job);
}

/** Stops a job's Cron timer only once its delete is durable. */
function stopCronAfterCommit(
  stopCron: (jobId: BriefingJobId) => void,
  jobId: BriefingJobId,
  ctx?: ExecutionContext,
): void {
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueCleanup("briefing.cron_delete", () => stopCron(jobId));
    return;
  }
  stopCron(jobId);
}

export async function resolveEffectiveJobTargetSpaceIdOp(
  deps: BriefingServiceDeps,
  workspaceId: WorkspaceId,
  job: Pick<AgentBriefingJobRecord, "target" | "targetEntityType" | "targetEntityId">,
  allSpaces: readonly Space[],
): Promise<SpaceId> {
  let entitySpaceId: SpaceId | null = null;
  if (job.targetEntityType && job.targetEntityId) {
    const targetLoaded = await loadEntityTargetRecord(deps.kernel, workspaceId, {
      entityType: job.targetEntityType,
      entityId: job.targetEntityId,
    });
    entitySpaceId = targetLoaded?.spaceId ?? null;
  }
  return resolveTargetSpaceId(job, allSpaces, entitySpaceId);
}

function assertJobTargetScopeOp(
  principal: Principal,
  jobId: BriefingJobId,
  action:
    | typeof SCOPE_ACTIONS.byKey.Read
    | typeof SCOPE_ACTIONS.byKey.Append
    | typeof SCOPE_ACTIONS.byKey.Write,
  targetSpaceId: SpaceId,
  allSpaces: readonly Space[],
  targetEntityType?: OpenEntityType | null,
  tags?: readonly string[],
): void {
  try {
    assertScope(
      principal.scope,
      action,
      { entityType: targetEntityType ?? "space", spaceId: targetSpaceId, ...(tags ? { tags } : {}) },
      allSpaces,
    );
  } catch (err) {
    rethrowAsResourceNotFound(err, `Briefing job "${jobId}" not found`);
  }
}

export async function authorizeBriefingJobRuntimeTargetOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  job: Pick<AgentBriefingJobRecord, "id" | "target" | "targetEntityType" | "targetEntityId">,
  action:
    | typeof SCOPE_ACTIONS.byKey.Read
    | typeof SCOPE_ACTIONS.byKey.Append
    | typeof SCOPE_ACTIONS.byKey.Write,
  allSpaces: readonly Space[],
  options: { readonly allowMissingEntity?: boolean | undefined } = {},
): Promise<SpaceId> {
  if (Boolean(job.targetEntityType) !== Boolean(job.targetEntityId)) {
    throw new InkadeError("NOT_FOUND", `Briefing job "${job.id}" not found`);
  }
  if (job.targetEntityType && job.targetEntityId) {
    const targetLoaded = await loadEntityTargetRecord(deps.kernel, principal.workspaceId, {
      entityType: job.targetEntityType,
      entityId: job.targetEntityId,
    });
    if (!targetLoaded && options.allowMissingEntity) {
      const fallbackSpaceId = resolveTargetSpaceId(job, allSpaces);
      assertJobTargetScopeOp(
        principal,
        job.id,
        action,
        fallbackSpaceId,
        allSpaces,
        job.targetEntityType,
        job.target.tags,
      );
      return fallbackSpaceId;
    }
    if (!isLoadedBriefingTargetAvailable(targetLoaded)) {
      if (!targetLoaded || !options.allowMissingEntity) {
        throw new InkadeError("NOT_FOUND", `Briefing job "${job.id}" not found`);
      }
    }
    if (targetLoaded) {
      const scopeTarget = toLoadedScopeTarget(targetLoaded);
      if (!hasScopeAccess(principal.scope, "read", scopeTarget, allSpaces)) {
        throw new InkadeError("NOT_FOUND", `Briefing job "${job.id}" not found`);
      }
      if (action !== SCOPE_ACTIONS.byKey.Read) {
        assertScope(principal.scope, action, scopeTarget, allSpaces);
      }
      const targetSpaceId = resolveTargetSpaceId(job, allSpaces, targetLoaded.spaceId);
      assertJobTargetScopeOp(
        principal,
        job.id,
        action,
        targetSpaceId,
        allSpaces,
        targetLoaded.scopeEntityType,
        targetLoaded.tags,
      );
      return targetSpaceId;
    }
  }
  const targetSpaceId = resolveTargetSpaceId(job, allSpaces);
  assertJobTargetScopeOp(
    principal,
    job.id,
    action,
    targetSpaceId,
    allSpaces,
    job.targetEntityType ?? (action === SCOPE_ACTIONS.byKey.Read ? "space" : "document"),
    job.target.tags,
  );
  return targetSpaceId;
}

export async function listBriefingJobsOp(
  deps: BriefingServiceDeps,
  principal: Principal,
): Promise<ListBriefingJobsResult> {
  const [jobs, allSpaces] = await Promise.all([
    deps.kernel.object.listBriefingJobs(principal.workspaceId),
    getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
  ]);
  return {
    jobs: await filterVisibleBriefingJobs(deps.kernel, principal, jobs, allSpaces),
    presets: BRIEFING_PRESET_TEMPLATES,
  };
}

export async function getBriefingJobOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  jobId: BriefingJobId,
): Promise<AgentBriefingJobRecord> {
  const [job, allSpaces] = await Promise.all([
    deps.kernel.object.getBriefingJobById(principal.workspaceId, jobId),
    getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
  ]);
  if (!job) {
    throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
  }
  await authorizeBriefingJobRuntimeTargetOp(deps, principal, job, "read", allSpaces);
  return enrichJobNextRun(job);
}

export async function createBriefingJobOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  rawInput: CreateBriefingJobInput,
  scheduleSingleJob: (job: AgentBriefingJobRecord) => void,
  ctx?: ExecutionContext,
): Promise<AgentBriefingJobRecord> {
  const input: ParsedCreateBriefingJobInput = createBriefingJobInputSchema.parse(rawInput);
  validateScheduleConfig(input.cronExpr, input.timezone);

  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const requiredPerm = input.target.mode === BRIEFING_TARGET_MODES.byKey.DailySection ? "append" : "write";
  const entitySpaceId = await authorizeOptionalJobTargetEntity(
    deps.kernel,
    principal,
    input,
    requiredPerm,
    allSpaces,
  );
  const targetSpaceId = resolveTargetSpaceId({ target: input.target }, allSpaces, entitySpaceId);
  assertScope(
    principal.scope,
    requiredPerm,
    { entityType: input.targetEntityType ?? "space", spaceId: targetSpaceId, tags: input.target.tags },
    allSpaces,
  );
  assertSourcesWithinScope(principal.scope, input.sources, allSpaces);

  if (input.executionPath === BRIEFING_EXECUTION_PATHS.byKey.ExternalAde && input.bindingId) {
    const binding = await deps.kernel.object.getThreadBindingById(principal.workspaceId, input.bindingId);
    if (!binding) {
      throw new InkadeError("VALIDATION_ERROR", `Thread binding "${input.bindingId}" not found`);
    }
  }

  const created = await deps.kernel.object.createBriefingJob(principal.workspaceId, input, {
    ...creationAudit(principal),
    targetEntityType: input.targetEntityType ?? null,
    targetEntityId: input.targetEntityId ?? null,
  });
  const enriched = enrichJobNextRun(created);
  scheduleCronAfterCommit(scheduleSingleJob, enriched, ctx);
  publishBriefingChangeAfterCommit(
    deps,
    principal,
    targetSpaceId,
    { entity: "briefing_job", action: "created", entityId: enriched.id },
    ctx,
  );
  return enriched;
}

export async function updateBriefingJobOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  jobId: BriefingJobId,
  rawInput: UpdateBriefingJobInput,
  scheduleSingleJob: (job: AgentBriefingJobRecord) => void,
  ctx?: ExecutionContext,
): Promise<AgentBriefingJobRecord> {
  const input: ParsedUpdateBriefingJobInput = updateBriefingJobInputSchema.parse(rawInput);
  const [existing, allSpaces] = await Promise.all([
    deps.kernel.object.getBriefingJobById(principal.workspaceId, jobId),
    getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
  ]);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
  }

  await authorizeBriefingJobRuntimeTargetOp(
    deps,
    principal,
    existing,
    existing.target.mode === BRIEFING_TARGET_MODES.byKey.DailySection ? "append" : "write",
    allSpaces,
  );

  const nextTarget = input.target ?? existing.target;
  const nextPerm = nextTarget.mode === BRIEFING_TARGET_MODES.byKey.DailySection ? "append" : "write";
  const nextTargetEntityType =
    input.targetEntityType !== undefined ? input.targetEntityType : existing.targetEntityType;
  const nextTargetEntityId =
    input.targetEntityId !== undefined ? input.targetEntityId : existing.targetEntityId;
  const nextEntitySpaceId = await authorizeOptionalJobTargetEntity(
    deps.kernel,
    principal,
    { targetEntityType: nextTargetEntityType, targetEntityId: nextTargetEntityId },
    nextPerm,
    allSpaces,
  );
  const nextSpaceId = resolveTargetSpaceId({ target: nextTarget }, allSpaces, nextEntitySpaceId);
  assertJobTargetScopeOp(principal, jobId, nextPerm, nextSpaceId, allSpaces, nextTargetEntityType, nextTarget.tags);

  validateScheduleConfig(input.cronExpr ?? existing.cronExpr, input.timezone ?? existing.timezone);
  assertSourcesWithinScope(principal.scope, input.sources ?? existing.sources, allSpaces);

  const updated = await deps.kernel.object.updateBriefingJob(principal.workspaceId, jobId, {
    ...input,
    ...creationAudit(principal),
  });
  const enriched = enrichJobNextRun(updated);
  scheduleCronAfterCommit(scheduleSingleJob, enriched, ctx);
  publishBriefingChangeAfterCommit(
    deps,
    principal,
    nextSpaceId,
    { entity: "briefing_job", action: "updated", entityId: enriched.id },
    ctx,
  );
  return enriched;
}

export async function deleteBriefingJobOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  jobId: BriefingJobId,
  stopCron: (jobId: BriefingJobId) => void,
  ctx?: ExecutionContext,
): Promise<void> {
  const [existing, allSpaces] = await Promise.all([
    deps.kernel.object.getBriefingJobById(principal.workspaceId, jobId),
    getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
  ]);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
  }
  const targetSpaceId = await authorizeBriefingJobRuntimeTargetOp(
    deps,
    principal,
    existing,
    "write",
    allSpaces,
    { allowMissingEntity: true },
  );

  await deps.kernel.object.deleteBriefingJob(principal.workspaceId, jobId);
  stopCronAfterCommit(stopCron, jobId, ctx);
  publishBriefingChangeAfterCommit(
    deps,
    principal,
    targetSpaceId,
    { entity: "briefing_job", action: "deleted", entityId: jobId },
    ctx,
  );
}

export async function listBriefingRunsOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  options?: ListBriefingRunsOptions,
): Promise<readonly AgentBriefingRunRecord[]> {
  const [runs, jobs, allSpaces] = await Promise.all([
    deps.kernel.object.listBriefingRuns(principal.workspaceId, options),
    deps.kernel.object.listBriefingJobs(principal.workspaceId),
    getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
  ]);
  return filterVisibleBriefingRuns(deps.kernel, principal, runs, jobs, allSpaces);
}

export async function dismissBriefingRunOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  runId: BriefingRunId,
  ctx?: ExecutionContext,
): Promise<AgentBriefingRunRecord> {
  const [existing, allSpaces] = await Promise.all([
    deps.kernel.object.getBriefingRunById(principal.workspaceId, runId),
    getAllWorkspaceSpaces(deps.kernel, principal.workspaceId),
  ]);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Briefing run "${runId}" not found`);
  }
  const job = await deps.kernel.object.getBriefingJobById(principal.workspaceId, existing.jobId);
  const spaceId = job
    ? await resolveEffectiveJobTargetSpaceIdOp(deps, principal.workspaceId, job, allSpaces)
    : (resolveFallbackSpace(allSpaces, { preferredPresets: ["inbox"] })?.id ?? allSpaces[0]?.id);
  if (!spaceId) {
    throw new InkadeError("NOT_FOUND", "No workspace space available for briefing run");
  }
  assertScope(principal.scope, "append", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId }, allSpaces);

  const updated = await deps.kernel.object.dismissBriefingRun(principal.workspaceId, runId);
  publishBriefingChangeAfterCommit(
    deps,
    principal,
    spaceId,
    {
      entity: "briefing_run",
      action: "dismissed",
      entityId: updated.id,
      meta: { jobId: updated.jobId },
    },
    ctx,
  );
  return updated;
}
