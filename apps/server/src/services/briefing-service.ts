import {
  BRIEFING_PRESET_TEMPLATES,
  createBriefingJobInputSchema,
  InkadeError,
  updateBriefingJobInputSchema,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type BriefingJobId,
  type BriefingRunId,
  type BriefingTriggerKind,
  type CreateBriefingJobInput,
  type ParsedCreateBriefingJobInput,
  type UpdateBriefingJobInput,
  type WorkspaceId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, type ListBriefingRunsOptions } from "@inkade/db";
import type { Cron } from "croner";
import type { ExecutionContext } from "../application/execution-context.ts";
import { defaultDnsResolver } from "../lib/ssrf-fetch.ts";
import type { Principal } from "../types.ts";
import { executeBriefingJob } from "./briefing/execution.ts";
import {
  assertSourcesWithinScope,
  creationAudit,
  enrichJobNextRun,
  filterVisibleBriefingJobs,
  filterVisibleBriefingRuns,
  recordScheduledFailure,
  registerCronForBriefingJob,
  resolveScheduledPrincipal,
  resolveTargetSpaceId,
  stopAndClearCronJobs,
  validateScheduleConfig,
} from "./briefing/schedule.ts";
import type {
  BriefingLlmOverrideResult,
  BriefingRuntimeTransport,
  BriefingServiceDeps,
  BriefingServiceTransport,
  ListBriefingJobsResult,
} from "./briefing/types.ts";
import { assertScope, getAllWorkspaceSpaces } from "./scope-guard.ts";

export type {
  BriefingLlmOverrideResult,
  BriefingServiceDeps,
  BriefingServiceTransport,
  ListBriefingJobsResult,
};

export class BriefingService {
  private readonly transport: BriefingRuntimeTransport;
  private readonly activeCronJobs = new Map<BriefingJobId, Cron>();
  private schedulerEnabled = false;

  constructor(
    private readonly deps: BriefingServiceDeps,
    transport?: BriefingServiceTransport,
  ) {
    this.transport = {
      fetchFn: transport?.fetchFn ?? ((input, init) => fetch(input, init)),
      resolveDns: transport?.resolveDns ?? defaultDnsResolver,
      allowLocalForTest: transport?.allowLocalForTest ?? false,
      generateBriefingText: transport?.generateBriefingText,
    };
  }

  setTestTransport(transport: BriefingServiceTransport): void {
    if (transport.fetchFn !== undefined) this.transport.fetchFn = transport.fetchFn;
    if (transport.resolveDns !== undefined) this.transport.resolveDns = transport.resolveDns;
    if (transport.allowLocalForTest !== undefined) {
      this.transport.allowLocalForTest = transport.allowLocalForTest;
    }
    if ("generateBriefingText" in transport) {
      this.transport.generateBriefingText = transport.generateBriefingText;
    }
  }

  async startScheduler(): Promise<void> {
    this.schedulerEnabled = true;
    await this.syncScheduler();
  }

  stopScheduler(): void {
    this.schedulerEnabled = false;
    stopAndClearCronJobs(this.activeCronJobs);
  }

  async syncScheduler(): Promise<void> {
    stopAndClearCronJobs(this.activeCronJobs);
    if (!this.schedulerEnabled) return;
    const jobs = await this.deps.briefingRepo.listAllEnabledBriefingJobs();
    for (const job of jobs) {
      this.scheduleSingleJob(job);
    }
  }

  private scheduleSingleJob(job: AgentBriefingJobRecord): void {
    registerCronForBriefingJob({
      activeCronJobs: this.activeCronJobs,
      schedulerEnabled: this.schedulerEnabled,
      job,
      onTick: (workspaceId, jobId) => {
        void this.executeScheduledJob(workspaceId, jobId);
      },
      warn: this.deps.logger?.warn,
    });
  }

  async listJobs(principal: Principal): Promise<ListBriefingJobsResult> {
    const [jobs, allSpaces] = await Promise.all([
      this.deps.briefingRepo.listBriefingJobs(principal.workspaceId),
      getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
    ]);

    return {
      jobs: filterVisibleBriefingJobs(principal, jobs, allSpaces),
      presets: BRIEFING_PRESET_TEMPLATES,
    };
  }

  async getJob(principal: Principal, jobId: BriefingJobId): Promise<AgentBriefingJobRecord> {
    const [job, allSpaces] = await Promise.all([
      this.deps.briefingRepo.getBriefingJobById(principal.workspaceId, jobId),
      getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
    ]);
    if (!job) {
      throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
    }
    const targetSpaceId = resolveTargetSpaceId(job, allSpaces);
    assertScope(
      principal.scope,
      "read",
      { spaceId: targetSpaceId, resourceType: "space" },
      allSpaces,
    );
    return enrichJobNextRun(job);
  }

  async createJob(
    principal: Principal,
    rawInput: CreateBriefingJobInput,
  ): Promise<AgentBriefingJobRecord> {
    const input: ParsedCreateBriefingJobInput = createBriefingJobInputSchema.parse(rawInput);
    validateScheduleConfig(input.cronExpr, input.timezone);

    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
    const targetSpaceId = resolveTargetSpaceId({ target: input.target }, allSpaces);
    const requiredPerm = input.target.mode === "daily_section" ? "append" : "write";
    assertScope(
      principal.scope,
      requiredPerm,
      { spaceId: targetSpaceId, resourceType: "space" },
      allSpaces,
    );
    assertSourcesWithinScope(principal.scope, input.sources, allSpaces);

    if (input.executionPath === "external_ade" && input.bindingId) {
      const binding = await this.deps.threadBindingRepo.getThreadBindingById(
        principal.workspaceId,
        input.bindingId,
      );
      if (!binding) {
        throw new InkadeError("VALIDATION_ERROR", `Thread binding "${input.bindingId}" not found`);
      }
    }

    const created = await this.deps.briefingRepo.createBriefingJob(
      principal.workspaceId,
      input,
      creationAudit(principal),
    );
    const enriched = enrichJobNextRun(created);
    this.scheduleSingleJob(enriched);

    this.deps.sseHub.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId: targetSpaceId,
      actorType: principal.actorType,
      payload: { entity: "briefing_job", action: "created", entityId: enriched.id },
    });

    return enriched;
  }

  async updateJob(
    principal: Principal,
    jobId: BriefingJobId,
    rawInput: UpdateBriefingJobInput,
  ): Promise<AgentBriefingJobRecord> {
    const input = updateBriefingJobInputSchema.parse(rawInput);
    const [existing, allSpaces] = await Promise.all([
      this.deps.briefingRepo.getBriefingJobById(principal.workspaceId, jobId),
      getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
    ]);
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
    }

    const oldSpaceId = resolveTargetSpaceId(existing, allSpaces);
    assertScope(
      principal.scope,
      existing.target.mode === "daily_section" ? "append" : "write",
      { spaceId: oldSpaceId, resourceType: "space" },
      allSpaces,
    );

    const nextTarget = input.target ?? existing.target;
    const nextSpaceId = resolveTargetSpaceId({ target: nextTarget }, allSpaces);
    assertScope(
      principal.scope,
      nextTarget.mode === "daily_section" ? "append" : "write",
      { spaceId: nextSpaceId, resourceType: "space" },
      allSpaces,
    );

    validateScheduleConfig(input.cronExpr ?? existing.cronExpr, input.timezone ?? existing.timezone);
    // Validate the merged result so a partial update cannot widen the read surface.
    assertSourcesWithinScope(principal.scope, input.sources ?? existing.sources, allSpaces);

    const updated = await this.deps.briefingRepo.updateBriefingJob(
      principal.workspaceId,
      jobId,
      { ...input, ...creationAudit(principal) },
    );
    const enriched = enrichJobNextRun(updated);
    this.scheduleSingleJob(enriched);

    this.deps.sseHub.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId: nextSpaceId,
      actorType: principal.actorType,
      payload: { entity: "briefing_job", action: "updated", entityId: enriched.id },
    });

    return enriched;
  }

  async deleteJob(principal: Principal, jobId: BriefingJobId): Promise<void> {
    const [existing, allSpaces] = await Promise.all([
      this.deps.briefingRepo.getBriefingJobById(principal.workspaceId, jobId),
      getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
    ]);
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
    }
    const targetSpaceId = resolveTargetSpaceId(existing, allSpaces);
    assertScope(
      principal.scope,
      "write",
      { spaceId: targetSpaceId, resourceType: "space" },
      allSpaces,
    );

    await this.deps.briefingRepo.deleteBriefingJob(principal.workspaceId, jobId);
    const liveCron = this.activeCronJobs.get(jobId);
    if (liveCron) {
      liveCron.stop();
      this.activeCronJobs.delete(jobId);
    }

    this.deps.sseHub.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId: targetSpaceId,
      actorType: principal.actorType,
      payload: { entity: "briefing_job", action: "deleted", entityId: jobId },
    });
  }

  async listRuns(
    principal: Principal,
    options?: ListBriefingRunsOptions,
  ): Promise<readonly AgentBriefingRunRecord[]> {
    const [runs, jobs, allSpaces] = await Promise.all([
      this.deps.briefingRepo.listBriefingRuns(principal.workspaceId, options),
      this.deps.briefingRepo.listBriefingJobs(principal.workspaceId),
      getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
    ]);
    return filterVisibleBriefingRuns(principal, runs, jobs, allSpaces);
  }

  async dismissRun(principal: Principal, runId: BriefingRunId): Promise<AgentBriefingRunRecord> {
    const [existing, allSpaces] = await Promise.all([
      this.deps.briefingRepo.getBriefingRunById(principal.workspaceId, runId),
      getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
    ]);
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Briefing run "${runId}" not found`);
    }

    const job = await this.deps.briefingRepo.getBriefingJobById(
      principal.workspaceId,
      existing.jobId,
    );
    const spaceId = job ? resolveTargetSpaceId(job, allSpaces) : DEFAULT_SPACE_IDS.inbox;
    assertScope(principal.scope, "append", { spaceId, resourceType: "space" }, allSpaces);

    const updated = await this.deps.briefingRepo.dismissBriefingRun(
      principal.workspaceId,
      runId,
    );

    this.deps.sseHub.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId,
      actorType: principal.actorType,
      payload: {
        entity: "briefing_run",
        action: "dismissed",
        entityId: updated.id,
        meta: { jobId: updated.jobId },
      },
    });

    return updated;
  }

  async runJobNow(
    principal: Principal,
    jobId: BriefingJobId,
    options?: {
      readonly simulateError?: string | undefined;
      readonly triggerKind?: BriefingTriggerKind | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<AgentBriefingRunRecord> {
    const [job, allSpaces] = await Promise.all([
      this.deps.briefingRepo.getBriefingJobById(principal.workspaceId, jobId),
      getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
    ]);
    if (!job) {
      throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
    }

    const targetSpaceId = resolveTargetSpaceId(job, allSpaces);
    const requiredTargetPerm =
      job.executionPath === "external_ade"
        ? "append"
        : job.target.mode === "daily_section"
          ? "append"
          : "write";
    assertScope(
      principal.scope,
      requiredTargetPerm,
      { spaceId: targetSpaceId, resourceType: "space" },
      allSpaces,
    );

    return executeBriefingJob({
      deps: this.deps,
      transport: this.transport,
      callerPrincipal: principal,
      job,
      allSpaces,
      targetSpaceId,
      triggerKind: options?.triggerKind ?? "manual",
      simulateError: options?.simulateError,
      ctx,
    });
  }

  /** Cron entry point: runs the job strictly as its creator, never as an admin. */
  async executeScheduledJob(workspaceId: WorkspaceId, jobId: BriefingJobId): Promise<void> {
    try {
      const [job, allSpaces] = await Promise.all([
        this.deps.briefingRepo.getBriefingJobById(workspaceId, jobId),
        getAllWorkspaceSpaces(this.deps.spaceRepo, workspaceId),
      ]);
      if (!job || !job.enabled) return;

      const scheduled = await resolveScheduledPrincipal(
        this.deps.tokenRuleRepo,
        workspaceId,
        job,
        allSpaces,
      );
      if (typeof scheduled === "string") {
        await recordScheduledFailure(this.deps.briefingRepo, workspaceId, job, scheduled);
        return;
      }

      const targetSpaceId = resolveTargetSpaceId(job, allSpaces);
      await executeBriefingJob({
        deps: this.deps,
        transport: this.transport,
        callerPrincipal: scheduled,
        job,
        allSpaces,
        targetSpaceId,
        triggerKind: "schedule",
      });
    } catch (err) {
      this.deps.logger?.error?.("Scheduled briefing execution failed", {
        workspaceId,
        jobId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
