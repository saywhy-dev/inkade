import type {
  AgentBriefingJobRecord,
  AgentBriefingRunRecord,
  BriefingJobId,
  BriefingRunId,
  BriefingRunStatus,
  ParsedCreateBriefingJobInput,
  UpdateBriefingJobInput,
} from "@inkade/core";
import type {
  BriefingJobCreationAudit,
  BriefingRepo,
  CreateBriefingRunInput,
  ListBriefingRunsOptions,
  UpdateBriefingRunInput,
} from "../ports/briefing.port.ts";
import {
  createBriefingJobSync,
  createBriefingRunSync,
  deleteBriefingJobSync,
  dismissBriefingRunSync,
  getBriefingJobByIdSync,
  getBriefingRunByIdSync,
  listAllEnabledBriefingJobsSync,
  listBriefingJobsSync,
  listBriefingRunsSync,
  updateBriefingJobSync,
  updateBriefingRunSync,
} from "./briefing-helpers.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers.ts";

export class SqliteBriefingRepo implements BriefingRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listBriefingJobs(workspaceId: string): Promise<readonly AgentBriefingJobRecord[]> {
    return syncToPromise(() => listBriefingJobsSync(this.ctx, workspaceId));
  }

  listAllEnabledBriefingJobs(): Promise<readonly AgentBriefingJobRecord[]> {
    return syncToPromise(() => listAllEnabledBriefingJobsSync(this.ctx));
  }

  getBriefingJobById(
    workspaceId: string,
    jobId: BriefingJobId | string,
  ): Promise<AgentBriefingJobRecord | null> {
    return syncToPromise(() => getBriefingJobByIdSync(this.ctx, workspaceId, jobId));
  }

  createBriefingJob(
    workspaceId: string,
    input: ParsedCreateBriefingJobInput,
    options?: { readonly id?: string | undefined } & BriefingJobCreationAudit,
  ): Promise<AgentBriefingJobRecord> {
    return this.ctx.tx.runAtomic(() => createBriefingJobSync(this.ctx, workspaceId, input, options));
  }

  updateBriefingJob(
    workspaceId: string,
    jobId: BriefingJobId | string,
    input: UpdateBriefingJobInput &
      BriefingJobCreationAudit & {
        readonly lastRunAt?: string | null | undefined;
        readonly lastStatus?: BriefingRunStatus | null | undefined;
      },
  ): Promise<AgentBriefingJobRecord> {
    return this.ctx.tx.runAtomic(() => updateBriefingJobSync(this.ctx, workspaceId, jobId, input));
  }

  deleteBriefingJob(workspaceId: string, jobId: BriefingJobId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() => deleteBriefingJobSync(this.ctx, workspaceId, jobId));
  }

  listBriefingRuns(
    workspaceId: string,
    options?: ListBriefingRunsOptions,
  ): Promise<readonly AgentBriefingRunRecord[]> {
    return syncToPromise(() => listBriefingRunsSync(this.ctx, workspaceId, options));
  }

  getBriefingRunById(
    workspaceId: string,
    runId: BriefingRunId | string,
  ): Promise<AgentBriefingRunRecord | null> {
    return syncToPromise(() => getBriefingRunByIdSync(this.ctx, workspaceId, runId));
  }

  createBriefingRun(
    workspaceId: string,
    input: CreateBriefingRunInput,
  ): Promise<AgentBriefingRunRecord> {
    return this.ctx.tx.runAtomic(() => createBriefingRunSync(this.ctx, workspaceId, input));
  }

  updateBriefingRun(
    workspaceId: string,
    runId: BriefingRunId | string,
    patch: UpdateBriefingRunInput,
  ): Promise<AgentBriefingRunRecord> {
    return this.ctx.tx.runAtomic(() => updateBriefingRunSync(this.ctx, workspaceId, runId, patch));
  }

  dismissBriefingRun(
    workspaceId: string,
    runId: BriefingRunId | string,
  ): Promise<AgentBriefingRunRecord> {
    return this.ctx.tx.runAtomic(() => dismissBriefingRunSync(this.ctx, workspaceId, runId));
  }
}
