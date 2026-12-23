import {
  BRIEFING_EXECUTION_PATHS,
  BRIEFING_TARGET_MODES,
  InkadeError,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type BriefingJobId,
  type BriefingRunId,
  type BriefingTriggerKind,
  type CreateBriefingJobInput,
  type UpdateBriefingJobInput,
  type WorkspaceId,
  BRIEFING_TRIGGER_KINDS,
} from "@inkade/core";
import type { ListBriefingRunsOptions } from "@inkade/db";
import type { Cron } from "croner";
import type { ExecutionContext } from "../application/execution-context.ts";
import { applySafeFetchTransport, createSafeFetchTransport } from "../lib/ssrf-fetch.ts";
import type { Principal } from "../types.ts";
import { executeBriefingJob } from "./briefing/execution.ts";
import {
  authorizeBriefingJobRuntimeTargetOp,
  createBriefingJobOp,
  deleteBriefingJobOp,
  dismissBriefingRunOp,
  getBriefingJobOp,
  listBriefingJobsOp,
  listBriefingRunsOp,
  resolveEffectiveJobTargetSpaceIdOp,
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

  /** Stops cron timers and awaits every currently executing scheduled/manual job tail. */
  async drainActiveJobs(): Promise<void> {
    this.stopScheduler();
    for (;;) {
      const tasks = [...this.jobExecutionQueues.values()];
      if (tasks.length === 0) return;
      await Promise.allSettled(tasks);
    }
  }

  async syncScheduler(): Promise<void> {
    stopAndClearCronJobs(this.activeCronJobs);
    if (!this.schedulerEnabled) return;
    const jobs = await this.deps.kernel.object.listAllEnabledBriefingJobs();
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

  createJob(
    principal: Principal,
    rawInput: CreateBriefingJobInput,
    ctx?: ExecutionContext,
  ): Promise<AgentBriefingJobRecord> {
    return createBriefingJobOp(
      this.deps,
      principal,
      rawInput,
      (job) => this.scheduleSingleJob(job),
      ctx,
    );
  }

  updateJob(
    principal: Principal,
    jobId: BriefingJobId,
    rawInput: UpdateBriefingJobInput,
    ctx?: ExecutionContext,
  ): Promise<AgentBriefingJobRecord> {
    return updateBriefingJobOp(
      this.deps,
      principal,
      jobId,
      rawInput,
      (job) => this.scheduleSingleJob(job),
      ctx,
    );
  }

  deleteJob(principal: Principal, jobId: BriefingJobId, ctx?: ExecutionContext): Promise<void> {
    return deleteBriefingJobOp(this.deps, principal, jobId, (id) => this.stopCronJob(id), ctx);
  }

  listRuns(principal: Principal, options?: ListBriefingRunsOptions): Promise<readonly AgentBriefingRunRecord[]> {
    return listBriefingRunsOp(this.deps, principal, options);
  }

  dismissRun(
    principal: Principal,
    runId: BriefingRunId,
    ctx?: ExecutionContext,
  ): Promise<AgentBriefingRunRecord> {
    return dismissBriefingRunOp(this.deps, principal, runId, ctx);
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
        this.deps.kernel.object.getBriefingJobById(principal.workspaceId, jobId),
        getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId),
      ]);
      if (!job) {
        throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
      }
      const requiredTargetPerm =
        job.executionPath === BRIEFING_EXECUTION_PATHS.byKey.ExternalAde || job.target.mode === BRIEFING_TARGET_MODES.byKey.DailySection ? "append" : "write";
      const targetSpaceId = await authorizeBriefingJobRuntimeTargetOp(
        this.deps,
        principal,
        job,
        requiredTargetPerm,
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
            this.deps.kernel.object.getBriefingJobById(workspaceId, jobId),
            getAllWorkspaceSpaces(this.deps.kernel, workspaceId),
          ]);
          if (!job || !job.enabled) return;

          const scheduled = await resolveScheduledPrincipal(
            {
              principalResolver: this.deps.principalResolver,
              kernel: this.deps.kernel,
            },
            workspaceId,
            job,
            allSpaces,
          );
          if (typeof scheduled === "string") {
            await recordScheduledFailure(this.deps.kernel, workspaceId, job, scheduled);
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
            triggerKind: BRIEFING_TRIGGER_KINDS.byKey.Schedule,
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
