import {
  InkadeError,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type BriefingJobId,
  type BriefingRunId,
  type BriefingTriggerKind,
  type CreateBriefingJobInput,
  type UpdateBriefingJobInput,
  type WorkspaceId,
} from "@inkade/core";
import type { ListBriefingRunsOptions } from "@inkade/db";
import type { Cron } from "croner";
import type { ExecutionContext } from "../application/execution-context.ts";
import { applySafeFetchTransport, createSafeFetchTransport } from "../lib/ssrf-fetch.ts";
import type { Principal } from "../types.ts";
import { executeBriefingJob } from "./briefing/execution.ts";
import {
  assertJobTargetScopeOp,
  createBriefingJobOp,
  deleteBriefingJobOp,
  dismissBriefingRunOp,
  getBriefingJobOp,
  listBriefingJobsOp,
  listBriefingRunsOp,
  resolveEffectiveJobTargetSpaceIdOp,
  toTargetRepos,
  updateBriefingJobOp,
} from "./briefing/job-ops.ts";
import {
  recordScheduledFailure,
  registerCronForBriefingJob,
  resolveScheduledPrincipal,
  stopAndClearCronJobs,
} from "./briefing/schedule.ts";
import type {
  BriefingLlmOverrideResult,
  BriefingRuntimeTransport,
  BriefingServiceDeps,
  BriefingServiceTransport,
  ListBriefingJobsResult,
} from "./briefing/types.ts";
import { getAllWorkspaceSpaces } from "./scope-guard.ts";

export type {
  BriefingLlmOverrideResult,
  BriefingServiceDeps,
  BriefingServiceTransport,
  ListBriefingJobsResult,
};

export class BriefingService {
  private readonly transport: BriefingRuntimeTransport;
  private readonly activeCronJobs = new Map<BriefingJobId, Cron>();
  private readonly jobExecutionQueues = new Map<BriefingJobId, Promise<unknown>>();
  private readonly runningScheduledJobIds = new Set<BriefingJobId>();
  private schedulerEnabled = false;

  constructor(
    private readonly deps: BriefingServiceDeps,
    transport?: BriefingServiceTransport,
  ) {
    this.transport = {
      ...createSafeFetchTransport(transport),
      generateBriefingText: transport?.generateBriefingText,
    };
  }

  setTestTransport(transport: BriefingServiceTransport): void {
    applySafeFetchTransport(this.transport, transport);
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
      onTick: (workspaceId, jobId) => this.executeScheduledJob(workspaceId, jobId),
      warn: this.deps.logger?.warn,
    });
  }

  private stopCronJob(jobId: BriefingJobId): void {
    const liveCron = this.activeCronJobs.get(jobId);
    if (liveCron) {
      liveCron.stop();
      this.activeCronJobs.delete(jobId);
    }
  }

  listJobs(principal: Principal): Promise<ListBriefingJobsResult> {
    return listBriefingJobsOp(this.deps, principal);
  }

  getJob(principal: Principal, jobId: BriefingJobId): Promise<AgentBriefingJobRecord> {
    return getBriefingJobOp(this.deps, principal, jobId);
  }

  createJob(principal: Principal, rawInput: CreateBriefingJobInput): Promise<AgentBriefingJobRecord> {
    return createBriefingJobOp(this.deps, principal, rawInput, (job) => this.scheduleSingleJob(job));
  }

  updateJob(
    principal: Principal,
    jobId: BriefingJobId,
    rawInput: UpdateBriefingJobInput,
  ): Promise<AgentBriefingJobRecord> {
    return updateBriefingJobOp(this.deps, principal, jobId, rawInput, (job) => this.scheduleSingleJob(job));
  }

  deleteJob(principal: Principal, jobId: BriefingJobId): Promise<void> {
    return deleteBriefingJobOp(this.deps, principal, jobId, (id) => this.stopCronJob(id));
  }

  listRuns(principal: Principal, options?: ListBriefingRunsOptions): Promise<readonly AgentBriefingRunRecord[]> {
    return listBriefingRunsOp(this.deps, principal, options);
  }

  dismissRun(principal: Principal, runId: BriefingRunId): Promise<AgentBriefingRunRecord> {
    return dismissBriefingRunOp(this.deps, principal, runId);
  }

  private async runExclusiveForJob<T>(jobId: BriefingJobId, fn: () => Promise<T>): Promise<T> {
    const prev = this.jobExecutionQueues.get(jobId) ?? Promise.resolve();
    const runPromise = prev.then(fn, fn);
    const settledTail = runPromise.then(
      () => undefined,
      () => undefined,
    );
    this.jobExecutionQueues.set(jobId, settledTail);
    try {
      return await runPromise;
    } finally {
      if (this.jobExecutionQueues.get(jobId) === settledTail) {
        this.jobExecutionQueues.delete(jobId);
      }
    }
  }

  async runJobNow(
    principal: Principal,
    jobId: BriefingJobId,
    options?: { readonly simulateError?: string | undefined; readonly triggerKind?: BriefingTriggerKind | undefined },
    ctx?: ExecutionContext,
  ): Promise<AgentBriefingRunRecord> {
    return this.runExclusiveForJob(jobId, async () => {
      const [job, allSpaces] = await Promise.all([
        this.deps.briefingRepo.getBriefingJobById(principal.workspaceId, jobId),
        getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
      ]);
      if (!job) {
        throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
      }
      const targetSpaceId = await resolveEffectiveJobTargetSpaceIdOp(this.deps, principal.workspaceId, job, allSpaces);
      const requiredTargetPerm =
        job.executionPath === "external_ade" || job.target.mode === "daily_section" ? "append" : "write";
      assertJobTargetScopeOp(
        principal,
        jobId,
        requiredTargetPerm,
        targetSpaceId,
        allSpaces,
        job.targetEntityType,
        job.target.tags,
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
    });
  }

  /** Cron entry point: re-resolves the creator's live Principal via `PrincipalResolver` fail-closed. */
  async executeScheduledJob(workspaceId: WorkspaceId, jobId: BriefingJobId): Promise<void> {
    if (this.runningScheduledJobIds.has(jobId)) return;
    this.runningScheduledJobIds.add(jobId);
    try {
      await this.runExclusiveForJob(jobId, async () => {
        try {
          const [job, allSpaces] = await Promise.all([
            this.deps.briefingRepo.getBriefingJobById(workspaceId, jobId),
            getAllWorkspaceSpaces(this.deps.spaceRepo, workspaceId),
          ]);
          if (!job || !job.enabled) return;

          const scheduled = await resolveScheduledPrincipal(
            {
              principalResolver: this.deps.principalResolver,
              tokenRuleRepo: this.deps.tokenRuleRepo,
              workspaceRepo: this.deps.workspaceRepo,
              targetRepos: toTargetRepos(this.deps),
            },
            workspaceId,
            job,
            allSpaces,
          );
          if (typeof scheduled === "string") {
            await recordScheduledFailure(this.deps.briefingRepo, workspaceId, job, scheduled);
            return;
          }

          const targetSpaceId = await resolveEffectiveJobTargetSpaceIdOp(this.deps, workspaceId, job, allSpaces);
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
      });
    } finally {
      this.runningScheduledJobIds.delete(jobId);
    }
  }
}
