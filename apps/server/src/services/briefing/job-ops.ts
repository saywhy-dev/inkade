import {
  BRIEFING_PRESET_TEMPLATES,
  createBriefingJobInputSchema,
  InkadeError,
  updateBriefingJobInputSchema,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type BriefingJobId,
  type BriefingRunId,
  type CreateBriefingJobInput,
  type EntityType,
  type ParsedCreateBriefingJobInput,
  type Space,
  type SpaceId,
  type UpdateBriefingJobInput,
  type WorkspaceId,
} from "@inkade/core";
import type { ListBriefingRunsOptions } from "@inkade/db";
import { resolveFallbackSpace } from "../../lib/default-space-resolver.ts";
import { publishSpaceEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { assertScope, getAllWorkspaceSpaces, rethrowAsResourceNotFound } from "../scope-guard.ts";
import { loadEntityTargetRecord, type PolymorphicTargetRepos } from "../wake/target-auth.ts";
import {
  assertSourcesWithinScope,
  authorizeOptionalJobTargetEntity,
  creationAudit,
  enrichJobNextRun,
  filterVisibleBriefingJobs,
  filterVisibleBriefingRuns,
  resolveTargetSpaceId,
  validateScheduleConfig,
} from "./schedule.ts";
import type { BriefingServiceDeps, ListBriefingJobsResult } from "./types.ts";

export function toTargetRepos(deps: BriefingServiceDeps): PolymorphicTargetRepos {
  return {
    spaceRepo: deps.spaceRepo,
    documentRepo: deps.documentRepo,
    outlineRepo: deps.outlineRepo,
    taskRepo: deps.taskRepo,
    projectRepo: deps.projectRepo,
    entityTagRepo: deps.entityTagRepo,
  };
}

export async function resolveEffectiveJobTargetSpaceIdOp(
  deps: BriefingServiceDeps,
  workspaceId: WorkspaceId,
  job: Pick<AgentBriefingJobRecord, "target" | "targetEntityType" | "targetEntityId">,
  allSpaces: readonly Space[],
): Promise<SpaceId> {
  let entitySpaceId: SpaceId | null = null;
  if (job.targetEntityType && job.targetEntityId) {
    const targetLoaded = await loadEntityTargetRecord(toTargetRepos(deps), workspaceId, {
      entityType: job.targetEntityType,
      entityId: job.targetEntityId,
    });
    entitySpaceId = targetLoaded?.spaceId ?? null;
  }
  return resolveTargetSpaceId(job, allSpaces, entitySpaceId);
}

export function assertJobTargetScopeOp(
  principal: Principal,
  jobId: BriefingJobId,
  action: "read" | "append" | "write",
  targetSpaceId: SpaceId,
  allSpaces: readonly Space[],
  targetEntityType?: EntityType | null,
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

export async function listBriefingJobsOp(
  deps: BriefingServiceDeps,
  principal: Principal,
): Promise<ListBriefingJobsResult> {
  const [jobs, allSpaces] = await Promise.all([
    deps.briefingRepo.listBriefingJobs(principal.workspaceId),
    getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId),
  ]);
  return { jobs: filterVisibleBriefingJobs(principal, jobs, allSpaces), presets: BRIEFING_PRESET_TEMPLATES };
}

export async function getBriefingJobOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  jobId: BriefingJobId,
): Promise<AgentBriefingJobRecord> {
  const [job, allSpaces] = await Promise.all([
    deps.briefingRepo.getBriefingJobById(principal.workspaceId, jobId),
    getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId),
  ]);
  if (!job) {
    throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
  }
  const targetSpaceId = await resolveEffectiveJobTargetSpaceIdOp(deps, principal.workspaceId, job, allSpaces);
  assertJobTargetScopeOp(principal, jobId, "read", targetSpaceId, allSpaces, job.targetEntityType, job.target.tags);
  return enrichJobNextRun(job);
}

export async function createBriefingJobOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  rawInput: CreateBriefingJobInput,
  scheduleSingleJob: (job: AgentBriefingJobRecord) => void,
): Promise<AgentBriefingJobRecord> {
  const input: ParsedCreateBriefingJobInput = createBriefingJobInputSchema.parse(rawInput);
  validateScheduleConfig(input.cronExpr, input.timezone);

  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  const requiredPerm = input.target.mode === "daily_section" ? "append" : "write";
  const entitySpaceId = await authorizeOptionalJobTargetEntity(
    toTargetRepos(deps),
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

  if (input.executionPath === "external_ade" && input.bindingId) {
    const binding = await deps.threadBindingRepo.getThreadBindingById(principal.workspaceId, input.bindingId);
    if (!binding) {
      throw new InkadeError("VALIDATION_ERROR", `Thread binding "${input.bindingId}" not found`);
    }
  }

  const created = await deps.briefingRepo.createBriefingJob(principal.workspaceId, input, {
    ...creationAudit(principal),
    targetEntityType: input.targetEntityType ?? null,
    targetEntityId: input.targetEntityId ?? null,
  });
  const enriched = enrichJobNextRun(created);
  scheduleSingleJob(enriched);
  publishSpaceEntityChanged(deps.sseHub, principal, targetSpaceId, {
    entity: "briefing_job",
    action: "created",
    entityId: enriched.id,
  });
  return enriched;
}

export async function updateBriefingJobOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  jobId: BriefingJobId,
  rawInput: UpdateBriefingJobInput,
  scheduleSingleJob: (job: AgentBriefingJobRecord) => void,
): Promise<AgentBriefingJobRecord> {
  const input = updateBriefingJobInputSchema.parse(rawInput);
  const [existing, allSpaces] = await Promise.all([
    deps.briefingRepo.getBriefingJobById(principal.workspaceId, jobId),
    getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId),
  ]);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
  }

  const oldSpaceId = await resolveEffectiveJobTargetSpaceIdOp(deps, principal.workspaceId, existing, allSpaces);
  assertJobTargetScopeOp(
    principal,
    jobId,
    existing.target.mode === "daily_section" ? "append" : "write",
    oldSpaceId,
    allSpaces,
    existing.targetEntityType,
    existing.target.tags,
  );

  const nextTarget = input.target ?? existing.target;
  const nextPerm = nextTarget.mode === "daily_section" ? "append" : "write";
  const nextTargetEntityType =
    input.targetEntityType !== undefined ? input.targetEntityType : existing.targetEntityType;
  const nextTargetEntityId =
    input.targetEntityId !== undefined ? input.targetEntityId : existing.targetEntityId;
  const nextEntitySpaceId = await authorizeOptionalJobTargetEntity(
    toTargetRepos(deps),
    principal,
    { targetEntityType: nextTargetEntityType, targetEntityId: nextTargetEntityId },
    nextPerm,
    allSpaces,
  );
  const nextSpaceId = resolveTargetSpaceId({ target: nextTarget }, allSpaces, nextEntitySpaceId);
  assertJobTargetScopeOp(principal, jobId, nextPerm, nextSpaceId, allSpaces, nextTargetEntityType, nextTarget.tags);

  validateScheduleConfig(input.cronExpr ?? existing.cronExpr, input.timezone ?? existing.timezone);
  assertSourcesWithinScope(principal.scope, input.sources ?? existing.sources, allSpaces);

  const updated = await deps.briefingRepo.updateBriefingJob(principal.workspaceId, jobId, {
    ...input,
    ...creationAudit(principal),
  });
  const enriched = enrichJobNextRun(updated);
  scheduleSingleJob(enriched);
  publishSpaceEntityChanged(deps.sseHub, principal, nextSpaceId, {
    entity: "briefing_job",
    action: "updated",
    entityId: enriched.id,
  });
  return enriched;
}

export async function deleteBriefingJobOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  jobId: BriefingJobId,
  stopCron: (jobId: BriefingJobId) => void,
): Promise<void> {
  const [existing, allSpaces] = await Promise.all([
    deps.briefingRepo.getBriefingJobById(principal.workspaceId, jobId),
    getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId),
  ]);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
  }
  const targetSpaceId = await resolveEffectiveJobTargetSpaceIdOp(deps, principal.workspaceId, existing, allSpaces);
  assertJobTargetScopeOp(principal, jobId, "write", targetSpaceId, allSpaces, existing.targetEntityType, existing.target.tags);

  await deps.briefingRepo.deleteBriefingJob(principal.workspaceId, jobId);
  stopCron(jobId);
  publishSpaceEntityChanged(deps.sseHub, principal, targetSpaceId, {
    entity: "briefing_job",
    action: "deleted",
    entityId: jobId,
  });
}

export async function listBriefingRunsOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  options?: ListBriefingRunsOptions,
): Promise<readonly AgentBriefingRunRecord[]> {
  const [runs, jobs, allSpaces] = await Promise.all([
    deps.briefingRepo.listBriefingRuns(principal.workspaceId, options),
    deps.briefingRepo.listBriefingJobs(principal.workspaceId),
    getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId),
  ]);
  return filterVisibleBriefingRuns(principal, runs, jobs, allSpaces);
}

export async function dismissBriefingRunOp(
  deps: BriefingServiceDeps,
  principal: Principal,
  runId: BriefingRunId,
): Promise<AgentBriefingRunRecord> {
  const [existing, allSpaces] = await Promise.all([
    deps.briefingRepo.getBriefingRunById(principal.workspaceId, runId),
    getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId),
  ]);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Briefing run "${runId}" not found`);
  }
  const job = await deps.briefingRepo.getBriefingJobById(principal.workspaceId, existing.jobId);
  const spaceId = job
    ? await resolveEffectiveJobTargetSpaceIdOp(deps, principal.workspaceId, job, allSpaces)
    : (resolveFallbackSpace(allSpaces, { preferredPresets: ["inbox"] })?.id ?? allSpaces[0]?.id);
  if (!spaceId) {
    throw new InkadeError("NOT_FOUND", "No workspace space available for briefing run");
  }
  assertScope(principal.scope, "append", { entityType: "space", spaceId }, allSpaces);

  const updated = await deps.briefingRepo.dismissBriefingRun(principal.workspaceId, runId);
  publishSpaceEntityChanged(deps.sseHub, principal, spaceId, {
    entity: "briefing_run",
    action: "dismissed",
    entityId: updated.id,
    meta: { jobId: updated.jobId },
  });
  return updated;
}
